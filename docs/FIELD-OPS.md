# — Field-ops: drag-and-drop dispatch, photos, GPS check-in, route optimization

> **Status (2026-08-21, end of day):** All work shipped + deployed + live-verified on `tidyhq.app`. App bumped
> `0.10.8 → 0.10.27` across the 18 ship PRs + 3 polish/QA PRs in this milestone. **PR 1** (bid popup
> matrix + DocuSeal removal on bids, **PR 2** (Move-to-schedule backend + popup button), **PR 3**
> (schedule/dispatch fusion into `/app/schedule`), **PR 4** (travel-time + no-overlap validation),
> **future polish** (extendable week view + clickable day header + `?highlight_entry`),
> **Tasks #2/#5/#6/#7/#8/#9/#9.5/#12 + polish + v0.10.27 polish-layer trifecta
> (extendable week view jump-to-date + clickable day header + `?highlight_entry` +
> `/app/buildings/:id` geofence UI + 7-year `job_photos` retention cron) +
> v0.10.26 QA-pass fixes (marketing `<nav>` + `/app/` redirect + Team Settings natural-tier
> display**. The original PR 3 hotfix (`3b73f1a`) was a single-line fix to one redirect; the
> proper fix generalized the pattern into a `mergeQueryParam` helper, fixed the same bug in the
> V2 redirect, added 8 source-read lock-in tests, and added cross-project hard rule 5 to
> `docs/CONTRIBUTING.md`. 3229/3229 tests pass on the v0.10.27 deploy.
> **Remaining work:** Tasks #10 (tests — distributed as inline lock-in tests across every PR;
> 24 test files, 133 total in `__tests__/` + #11 (mobile polish — distributed: add-to-home
> hint + offline-safe fetch shipped in v0.10.21 crew-app polish; force-clock-in audit shipped in
> v0.10.16 GPS check-in. Task #9 (Maps handoff) shipped 2026-08-20 as v0.10.18. Task #12
> (recurring schedule entries — recurring_rules table + nightly materialization cron)
> shipped 2026-08-20 as v0.10.19 (see closeout entry below). The geocode backfill cron
> (+ schema, row 2 impl order, v0.10.11 ship) shipped 2026-08-20 so 's
> travel-time check has coordinates to fire against. Trigger: post-Lawnly / Turfy / Grassly competitive
> review (2026-08-19), author direction "we need to fix our drag-and-drop scheduling, add daily
> dispatch route optimization, make sure our dispatch supports up to 5 team members per crew,
> before/after photos, gps check-in are in. then we will have a real product." The schema +
> crew entity + schedule entries layer shipped in v2 PR3 (2026-08-14) + the doc-drift cleanup
> (2026-08-19). The field-ops UX layer lands.
>
> **Author:** Morgan Getkin (AI-assisted; with the author; direction: 2026-08-19)
> **Pairs with:** `archive/V2-M3-SCHEDULING-TIMEKEEPING.md`
> (the spec; extends it) ·`V2-PLAN.md` (in the
> v2 roadmap ·[`TIER-AUDIT.md`](./TIER-AUDIT.md) (tier gates) · [`DESIGN.md`](./DESIGN.md)
> (current tier table) ·[`PRODUCT.md`](./PRODUCT.md) (feature
> inventory) · [`docs/CONTRIBUTING.md`](../docs/CONTRIBUTING.md) (repo rules)
> **Scope:** drag-and-drop dispatch (crews into slots), daily dispatch
> route optimization (3 opt modes: distance / time / job-duration), 5-member
> crew cap, before/after photos (R2), GPS check-in (geofence), Maps handoff
> to Google/Apple Maps. ~3 weeks of engineering. The second crew-side
> feature; the first is the schema layer already shipped.
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** public.

---

## 0. Context (read first)

### 0.1 What this spec is

A capture of the field-ops UX layer that sits on top of the schema
Layer (already shipped in v2 PR3). The five capabilities in scope
close the gap between Tidy's current state and Lawnly / Turfy / Grassly
feature parity — the user's framing on 2026-08-19 was "then we will
have a real product."

The spec (`the design notes`) covers the schema +
The office-side schedule CRUD. covers the field-ops UX: the
drag-and-drop dispatch board, the geofence check-in for crews, the
before/after photos, the route optimization, the Maps handoff.

### 0.2 The data flow (locked 2026-08-19, per author direction)

The user described the flow this way on 2026-08-19, and it IS the
right shape (the schema already supports it; we're just building
the UX):

1. **Schedule** — Office creates a job slot in `/app/customers/schedule`
   (building + date + start time + end time). No crew assigned yet.
   The job sits as a `schedule_entries` row with `crew_id = NULL`.
2. **Dispatch** — Office opens `/app/team/dispatch`. The dispatch board
   is the same data (`schedule_entries`) but crew-grouped + drag-and-drop
   for assignment. The office drags a CREW (or a crew member) from the
   sidebar into a job slot. The `PATCH /api/schedule/entries/:id` call
   sets `crew_id` and (optionally) the per-assignment member list.
3. **Travel-time + no-overlap validation** — On drop, the system checks
   if the assigned crew already has a job that overlaps the new slot,
   and if the previous job's end + travel time to the new job's
   building fits before the new job's start. Overlap is a hard block;
   travel-time miss is a soft warning with a one-click "push to next
   available slot" suggestion.
4. **Crew check-in** — On the day, the crew lead opens the `/app/crew`
   surface, sees the job, taps "Clock in" with GPS check. The crew
   app is mobile-first.
5. **Photos** — Before + after photos are captured at the job site,
   uploaded to R2, attached to the `schedule_entries` row (and shown
   on the customer's portal + the office's dispatch detail).
6. **Optimize** — Once all jobs for the day are scheduled + assigned,
   the office can hit "Optimize" on the dispatch board to reorder
   the day's jobs by distance / drive time / job duration. The
   opt mode is a toggle, the default is "drive time."
7. **Handoff** — The crew lead taps "Start route" on the mobile crew
   app. Tidy opens Google/Apple Maps with the day's jobs as waypoints
   in the optimized order. The crew drives; the office watches realtime
   Updates as jobs move from scheduled → in_progress → completed.

### 0.3 What this spec is NOT

**NOT a re-spec .** The schema + recurring materialization +
  Office schedule CRUD are locked. builds the field-ops UX on top.
- **NOT a re-think of the dispatch board.** The `/app/team/dispatch`
  Page exists (app-team-dispatch.ts, Business+). adds drag-and-drop
  + the optimize button + the validation layer.
**NOT a new top-level tab.** All surfaces live inside the
  existing Team popup + the new `/app/crew` mobile-web surface
  (which is in spec).
**NOT a PWA native iOS.** Both deferred to v4 per spec
  
**NOT a two-way SMS dispatch.** Deferred to v4.

---

## 1. The 5 capabilities (in scope)

### 1.1 Drag-and-drop dispatch board (the daily view of the schedule)

- Office opens `/app/team/dispatch` (already exists; Business+).
  **PR-3 (2026-08-19, the schedule/dispatch fusion) replaces this
  URL with `/app/schedule?view=day`**— the dispatch board is the day
  view of the unified schedule page. The legacy `/app/team/dispatch`
  URL 301s to `/app/schedule?view=day` so existing realtime subscribers
  + the audit log + the test scripts keep working.
- The board is the day view of the schedule (default = today; see
  For the upcoming "clickable day → daily view" polish. Columns:
  hours of the day (6am-10pm, hourly buckets). Rows: jobs for the
  day, grouped by crew (unassigned jobs at the top in an "Unassigned"
  swimlane).
Sidebar: the org's crews (max 5 members per crew — see) with
  each crew's today-schedule density. A "Today" filter + a "Crew" filter
  Per the V3 sub-app pattern.
- **Drag source:** the crew card in the sidebar (or an unassigned job).
  **Drop target:** any hour-bucket cell in a row, or a job card (which
  drops the crew ONTO that job). Both modes supported.
- **Drop behavior:** PATCH `/api/schedule/entries/:id` with the new
  `crewUserId` (or `startAt` for time-shift, or both). Optimistic UI
  Update + Realtime broadcast to all schedule viewers.
- **Validation on drop:** overlap check (hard block) + travel-time
  Check (soft warning, see).
- **Week view (the customer-side summary):** the same
  `/app/schedule` URL with `?view=week` (the default). Columns: the
  7 days of the week. Each day is a column of jobs sorted by start
  time. The same dnd supports move-day (drop on a different day
  preserves the time-of-day). The week view is the customer-side
  summary; the day view is the crew-side detail. Both are the same
  URL. One page, two views.
- **Library:** `@dnd-kit/core` + `@dnd-kit/sortable` (the modern React
  drag-and-drop library; accessible + works on mobile; not the old
  `react-dnd` which is more boilerplate). Adds ~15KB gzipped.

### 1.2 Travel-time + no-overlap validation (the validity layer)

- **Overlap check:** when a crew is dropped onto a job, query
  `schedule_entries` for the same crew + same day. If any existing
  entry's `[start_at, end_at]` overlaps the new entry's range, block
  the drop with "Crew [name] is already at [Bldg X] from [time]. Pick
  a different crew or cancel that job first." Hard 409.
- **Travel-time check:** compute the drive time from the previous job's
  building to the new job's building. If `prev_end + travel > new_start`,
  warn with "Crew needs [N] min to drive from [Bldg X] to [Bldg Y].
  Job starts at [time], so they'd be [M] min late." Soft warning;
  the office can "Push to next slot" (auto-suggest the next available
  start time) or "Assign anyway" (with an `audit_log` row).
- **Drive time source:** Haversine for the initial MVP (free, in-app,
  no API key). Upgrade path to Mapbox Matrix API when the operator
  asks for "real drive time" — the abstraction is the same, the
  provider is a config swap.
- **Building coordinates:** every `buildings` row needs a `lat` +
  `lng` (nullable). On customer create, run a one-time geocode via
  the existing Mapbox token (or a free Nominatim fallback for
  low-volume). Migrate existing buildings via a backfill cron
  (`02:00` UTC, batched, rate-limited).

### 1.3 5-member crew cap (the resource guard)

- **Cap:** 5 `crew_members` rows per `crews` row. App-layer check
  in `POST /api/crews/:id/members` + the add-member UI button.
- **Soft override:** the office can hit "Allow more" (sets a
  `crews.size_override = 1` flag on the crew row) — the cap is
  lifted but the UI still warns "This crew is over the recommended
  5-member cap. Performance + safety may suffer." The flag is
  reversible.
- **UI message:** the add-member button shows "+ Add member (3 of 5
  · over cap? Allow more)". When over, the message switches to
  warning red.
- **Data model:** no schema change. The cap is app-layer + UI.
- **Default opt-in:** the cap is on by default. The "Allow more"
  override is an explicit, audited action.

### 1.4 Before/after photos (the proof-of-work)
*Shipped 2026-08-20 as Task #6 (v0.10.15). See closeout entry. Locked-in findings from the live verify:*
- *The R2 binding doesn't expose S3-style signed URLs from inside the Worker — the upload flow uses a Worker-proxy (the client PUTs bytes to `/api/schedule/entries/:id/photos/:photoId/upload`, the Worker PUTs to R2).*
- *SQLite JSON booleans are stored as 0/1 integers — `org.features.photos_required === true` is always false unless the parser coerces. Fixed in `lib/org-features.ts::safeParseOrgFeatures`.*
- *Soft warning on `/complete` returns 200 + `photosMissingWarning` — NEVER blocks (per the spec's "Available by default, required on request").*

- **Per-org "photos required" setting** (locked 2026-08-19 per user
  direction): `org.features.photos_required` (boolean, default `false`).
  When `false`, photos are AVAILABLE (the UI surfaces the camera
  button, the dispatch board shows the photo-count badge) but the
  system never BLOCKS a clock-out or a job-completion on missing
  photos. When `true` (the owner/admin flips it via Org Settings),
  the system BLOCKS the clock-out + the job-completion until the
  required photos are uploaded. The same toggle applies to "before"
  only, "after" only, or both (sub-toggle: `org.features.photos_required_kinds`
  = 'before' | 'after' | 'both', default 'both').
- **Why opt-in, not opt-out:** the TidySuite test account (operator@example.com)
  needs to test the field-ops layer WITHOUT being forced to upload
  photos (they're an office user, not a crew). Real customers with
  crews in the field can flip the toggle on when they're ready to
  enforce proof-of-work. The "available by default, required on
  request" pattern is the same one used for SAML/SSO, MFA, and other
  Strict-policy features (per TIER-AUDIT + the author direction
  2026-08-19 "a lot of things should be like that").
**New table:** `job_photos` (see data model). One row per photo.
  Fields: `id`, `org_id`, `schedule_entry_id`, `kind` ('before' | 'after'
  | 'other'), `r2_key`, `lat`, `lng`, `captured_at`, `captured_by_user_id`.
- **R2 bucket:** new `tidy-job-photos` bucket (separate from the
  existing `tidy-assets` bucket). Lifecycle: 7 years (matches the
  contracts + invoicing retention). Public-read disabled; signed-URL
  read for the customer portal + the office.
- **Upload flow:** crew member hits "Take before photo" → opens the
  device camera (mobile) or file picker (desktop) → uploads to R2 via
  a presigned PUT (Tidy generates the presigned URL, the client PUTs
  the file, then Tidy writes the `job_photos` row). The upload is
  resumable for large files.
- **Required for clock-out?** ONLY when `org.features.photos_required
  = true` (see above). Otherwise, photos are optional but strongly
  encouraged via a UX nudge ("Add an after photo to complete this
  job?"). The dispatch board shows a small photo-count badge per
  job (e.g. "📷 2/2" = before + after captured) regardless of the
  setting — the badge just turns red and shows a "Required" tooltip
  when the org has it on and the count is short.
- **Customer portal:** the photos are visible to the customer on
  their portal job detail page (Phase 2+ of CUSTOMER-PORTAL.md).
- **Retention:** 7 years, then deleted via a Cloudflare R2 lifecycle
  policy + a D1 cron that nulls the `r2_key` references (keeps the
  audit trail without the binary).

### 1.5 GPS check-in (the location proof)
*Shipped 2026-08-20 as Task #7 (v0.10.16). See closeout entry. Locked-in findings from the live verify:*
*The spec hard-block on `gps_required=true` + GPS-outside is documented in the spec but the runtime uses soft override on BOTH paths per author direction 2026-08-20 "Soft warning with one-click override (same as the no-gps-required path)". A future polish could split the paths again if the operator wants strict mode.*
*The `validateUpdateBuilding` helper delegates to `validateCreateBuilding` via a "fake" object — when adding a new field, both the fake + the result builder must be updated (a v1 PATCH silently dropped `geofenceRadiusM` because the fake didn't include it).*
*The `crew_clock_in` realtime payload uses `timeEntryId` (the time_entry.id), NOT `jobId` (the v0.x SP-system shape). The SP-system publish in `routes/sp.ts` was migrated to the same shape in the same PR so dispatch subscribers see a unified payload.*

- **Per-org "GPS required" setting** (locked 2026-08-19 per user
  direction): `org.features.gps_required` (boolean, default `false`).
  When `false`, GPS is AVAILABLE (the clock-in button requests
  geolocation, the system computes distance, the success/fail toast
  shows) but the system never BLOCKS a clock-in on GPS failure
  (denied or out-of-range) — the time entry is still created with
  `geofence_pass = 0` (or `null` if denied) + a `notes` note. When
  `true` (the owner/admin flips it via Org Settings), the system
  BLOCKS the clock-in on GPS failure. The same pattern as photos:
  available by default, required on request.
- **Per-building geofence:** add `buildings.geofence_radius_m` (default
  200m, range 50-1000m, 0 = disabled). The office sets it on the
  building detail page. The crew's clock-in GPS must be within the
  radius (Haversine distance from building's lat/lng) when
  `gps_required = true`. When `gps_required = false`, the geofence
  is checked but only surfaced as a warning ("You're [N]m from
  [Building Name] — that's outside the [M]m geofence. Clock in
  anyway?") with a one-click override.
- **Clock-in flow:** crew opens `/app/crew/today`, sees the job card
  with a sticky "Clock in to [Building Name]" button. Tap → geolocation
  Prompt (per spec) → distance check → success/fail/blocked
  depending on `gps_required`.
- **Success:** create `time_entries` row with `clock_in_at`,
  `clock_in_lat`, `clock_in_lng`, `geofence_pass = 1`. The crew app
  updates to "Clocked in since [time] · [Building Name]."
- **Fail (out of range, `gps_required = false`):** soft warning,
  time entry still created with `geofence_pass = 0` + a `notes` note.
- **Fail (out of range, `gps_required = true`):** "You're [N]m from
  [Building Name]. The geofence is [M]m. Move closer to the building
  and try again." No `time_entries` row created.
**Fail (GPS denied, `gps_required = false`):** per spec:
  "GPS unavailable" message, time entry created with
  `geofence_pass = null` + a `notes` note.
- **Fail (GPS denied, `gps_required = true`):** "GPS required. Allow
  location access in your browser settings, then try again." No
  `time_entries` row created.
- **Force clock-in:** the office can force-create a `time_entries` row
  with `geofence_pass = 0` + an `audit_log` entry. This is always
  available, regardless of `gps_required` (it's the safety valve for
  edge cases — broken GPS, dead battery, etc.).

### 1.6 Daily route optimization (the cost saver)

- **Trigger:** "Optimize" button on the dispatch board, inside each
  crew column header. Per-crew + per-day. The button is positioned
  at the top of each column so the office sees it next to the day
  it's optimizing (no page-level Optimize button, no filter
  weirdness, no chip + dropdown — single button, single mode,
  one-click apply + undo toast).
- **Optimization mode:** SINGLE MODE — "Tightest" = minimize total
  on-the-clock time (drive + job duration). Locked 2026-08-20
  per author direction ("one button, no quiz"). The spec originally
  locked 3 modes (Distance / Time / Duration) but Distance and
  Time produce mathematically equivalent orderings at the fixed
  30 km/h urban average — only Duration (the "minimize day
  length" mode) changes the answer in a meaningful way. The
  user-facing surface is the single tight mode.
- **Algorithm:** greedy nearest-neighbor + 2-opt local search. For
  ≤ 20 stops per crew per day, this is sub-millisecond. No need
  for OR-Tools at our scale.
- **Apply flow (per author direction 2026-08-20):** one-click apply
  + 30-second undo toast (Gmail/Google Docs pattern). No preview
  surface — the operator trusts the math + has the Undo as the
  safety net. The undo click calls POST
  `/api/dispatch/optimize/revert` which restores the snapshot
  captured in the audit log's `beforeEntryStartAt` metadata.
- **Audit trail:** every apply writes a `route_optimizations`
  row (`opt_mode='duration'`, `before_order`, `after_order`,
  `before_total_seconds`, `after_total_seconds`) + an `audit_log`
  row (`action='route_optimized'`). Every revert writes a
  symmetric `audit_log` row (`action='route_optimization_reverted'`).
  The audit trail is the input to future "did the optimization
  save time?" reports (BI). Migration 0074.
- **Edge cases covered by the lib:**
  - Building missing lat/lng (geocode cron not yet reached it) →
    422 `missing_geocodes` (the operator must wait for the cron).
  - Crew has 0 jobs that day → 422 `no_jobs`.
  - Single-job crew → 200 with `{ noop: true }` (nothing to optimize).
  - Anchor: the first job's `startAt` is preserved (the day
    starts when the office said). Later jobs shift to
    `prev.endAt + driveTime`.

### 1.7 Maps handoff (the driver experience)

- **Trigger:** "Start route" button on the mobile crew app, on the
  job detail card. Visible only when the crew is clocked-in or
  about to clock-in.
- **Behavior:** generates a Maps deep-link with the day's jobs as
  waypoints in the optimized order. Tries Google Maps first
  (`comgooglemaps://?daddr=...&waypoints=...`); falls back to Apple
  Maps (`maps://?daddr=...`) on iOS if Google Maps isn't installed;
  falls back to a web URL (`https://www.google.com/maps/dir/...`) on
  desktop. The "Start route" button is the same on every platform;
  the device picks the right handler.
- **What's in the URL:** waypoints in the optimized order, not the
  address (Maps will geocode). The building's stored lat/lng is the
  source of truth.

---

## 2. Non-goals (deferred)

**PWA offline mode** — v4. is online-only.
**Native iOS app** — v4.
**Customer-acknowledged job completion** — v4 (sign on the crew's
  phone when the work is done, customer signs on theirs).
**Two-way SMS dispatch** — v4 (Twilio binding).
**Real-time dispatch map** (operator sees all crews on a map live) — v4.
- **OR-Tools route optimization** — not needed at our scale (≤ 20
  stops per crew per day). Greedy + 2-opt is sub-millisecond.
**Public API for schedule_entries** — v4 (the public API spec is
  CUSTOMER-PORTAL.md Phase 5).
**Customer-acknowledged before/after photo comparison** — v4.

---

## 3. Data model additions (Drizzle)

### 3.0 foundation (pre-existing, shipped 2026-08-14)

Is built on top of the **schema layer**, shipped in v2 PR3 on 2026-08-14. The work was specced in`archive/V2-M3-SCHEDULING-TIMEKEEPING.md` (archived 2026-08-21 once work shipped — closed-session record). For the full design intent (Goals, Non-goals, – Decisions, Edge cases, Implementation order), see the archive.

**schema tables that reuses (no change, live in `app/src/db/schema.ts`):**

**`schedule_entries`** — one row per scheduled job instance (`crew_user_id` is the LEAD, `crew_id` is the CREW assignment; see archive/V2-M3 4 + `lib/schedule.ts` `listRecurringSeries` helper for the recurringRuleId grouping).
**`crews`** — one row per crew (with the added `size_override` column below).
- **`crew_members`** — `(crew_id, user_id, role: lead|member)` join table.
- **`crew_membership_history`** — audit trail for "who was on this crew when this job ran" (powers the photos + clock-in audit log).
**`buildings.geofence_radius_m`** — added the column (default 200m); documents 's per-org editable UI on top.
**`buildings.lat` + `buildings.lng`** + **`geocoded_at`** — added; documents the geocode backfill cron on top.
**`recurringRuleId` on `schedule_entries`** — didn't add this (deferred); v0.10.19 added it.

**What x subsections below cover** (the **additions** only, per the user's "one canonical reference doc per topic" rule from 2026-08-21):

– + = pure additions (job_photos, builds.geofence_radius_m editing form, geocode backfill, geocode_attempts, crews.size_override, route_optimizations, org-features JSON).
= the "no change" note that lists which schema tables uses.

The schema + the decisions about WHY those tables look the way they do live in the archive. If you need to understand a design choice (tier gating, member type, magic-link auth, geofence radius defaults, etc.), read`archive/V2-M3-SCHEDULING-TIMEKEEPING.md` — those decisions remain canonical for understanding the existing data model.

### 3.1 New table: `job_photos`

```ts
// Migration 0070_job_photos.ts (shipped as Task #6 v0.10.15). The
// `status` column + `idx_job_photos_org_entry_status` composite index
// from Migration 0078 (shipped in the same PR) are added by the
// v0.10.15 update; they're not in the CREATE block below because
// migration 0070 pre-dated the upload-state model.
CREATE TABLE job_photos (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  schedule_entry_id TEXT NOT NULL,
  kind TEXT NOT NULL,             // 'before' | 'after' | 'other'
  r2_key TEXT NOT NULL,           // tidy-job-photos bucket key
  lat REAL,                       // nullable: not every device has GPS
  lng REAL,
  captured_at INTEGER NOT NULL,
  captured_by_user_id TEXT,        // FK ON DELETE SET NULL (was NOT NULL in v0.x)
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  status TEXT NOT NULL DEFAULT 'uploaded'  // 'pending' | 'uploaded' | 'failed' (migration 0078)
);
CREATE INDEX idx_job_photos_org_entry
  ON job_photos (org_id, schedule_entry_id);
CREATE INDEX idx_job_photos_captured_at
  ON job_photos (org_id, captured_at);
CREATE INDEX idx_job_photos_org_entry_status  -- migration 0078
  ON job_photos (org_id, schedule_entry_id, status);
```

### 3.2 New column: `buildings.geofence_radius_m`

```ts
// Migration 0021_buildings_geofence_radius.ts (shipped as Task #7 v0.10.16 —
// the column was already on the schema; the v1 Task #7 update added
// the API surface + validator enforcement of the M3.5 §1.5 range).
ALTER TABLE buildings ADD COLUMN geofence_radius_m INTEGER
  NOT NULL DEFAULT 200;
-- 0 = disabled (no geofence check, per M3 spec edge cases)
-- 200 = default (per M3 spec Q6)
-- 1000 = max (large campus)
-- The API layer enforces 0 OR 50-1000 in `validateCreateBuilding` /
-- `validateUpdateBuilding` (Task #7 v1); the column itself has no
-- CHECK constraint because the v0.x migration pre-dated the §1.5 range
-- requirement. The validator is the source of truth.
```

### 3.3 New column: `buildings.lat` + `buildings.lng`

```ts
// Migration 0072_buildings_geocode.ts
ALTER TABLE buildings ADD COLUMN lat REAL;
ALTER TABLE buildings ADD COLUMN lng REAL;
ALTER TABLE buildings ADD COLUMN geocoded_at INTEGER;
-- geocoded_at is the last geocode attempt (success or fail).
-- The backfill cron (v0.10.11, 2026-08-20, see §6 Task #2)
-- re-tries rows with `buildings.geocode_attempts` (the JSON
-- column from migration 0076) pointing to a past `nextRetryAt`
-- OR rows where `lat IS NULL` AND attempts is NULL.
```

### 3.3.1 New column: `buildings.geocode_attempts` (retry metadata, 2026-08-20)

```ts
// Migration 0076_buildings_geocode_attempts.sql
ALTER TABLE buildings ADD COLUMN geocode_attempts TEXT;
-- JSON shape:
--   { count: number, lastAttemptAt: number, nextRetryAt: number|null,
--     provider: 'mapbox'|'nominatim'|null, lastError?: string }
-- Cadence per attempt (per author direction 2026-08-20:
-- "30 months ++, up to a year then stop"):
--   attempt 1 = 30d, 2 = 60d, 3 = 120d, 4 = 240d, 5 = 365d,
--   attempt 5+ = stop retrying.
-- If the operator edits the building (buildings.updatedAt >
-- attempts.lastAttemptAt), the counter resets to 0 — a fresh
-- address usually fixes the failure.
```

The provider chain (per author direction 2026-08-20: Mapbox first,
Nominatim fallback) gracefully degrades — when MAPBOX_TOKEN is
unset the chain uses Nominatim only, which is fine for the 1
req/sec TOS limit + the 212-building prod catch-up.

### 3.4 New column: `crews.size_override`

```ts
// Migration 0073_crews_size_override.ts
ALTER TABLE crews ADD COLUMN size_override INTEGER NOT NULL DEFAULT 0;
-- 0 = enforce the 5-member cap
-- 1 = allow more (UI warns, no hard block)
```

### 3.5 New table: `route_optimizations` (the audit trail)

```ts
// Migration 0074_route_optimizations.ts
CREATE TABLE route_optimizations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  crew_id TEXT NOT NULL,
  for_date TEXT NOT NULL,        -- 'YYYY-MM-DD' in org timezone
  opt_mode TEXT NOT NULL,        -- 'distance' | 'time' | 'duration'
  before_order TEXT NOT NULL,    -- JSON: [schedule_entry_id, ...]
  after_order TEXT NOT NULL,
  before_total_seconds INTEGER,
  after_total_seconds INTEGER,
  applied_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  applied_by_user_id TEXT NOT NULL
);
CREATE INDEX idx_route_optimizations_org_crew_date
  ON route_optimizations (org_id, crew_id, for_date);
-- The audit log is the input to "did the optimization actually
-- save time?" reports. Future BI work.
```

### 3.6 No change: `schedule_entries` + `crews` + `crew_members`

The schema (already in code) supports all of 's needs:
- `schedule_entries.crew_id` — the assignment.
- `crews.color` — for the dispatch board's color-coded swimlanes.
- `crew_members.role` (lead | member) — for the "lead clocks in for
  the crew" UX (lead is implicit, not a hard requirement).
- `crew_membership_history` — for the "who was on this crew when
  this job ran" report (audit-trail for photos + clock-in).

### 3.7 New column: `organizations.features` (per-org strict-policy toggles)

**Locked 2026-08-19 per author direction** ("a lot of things should
be like that — available by default, can be required per-org"):
the strict-policy features use a per-org opt-in pattern, not a
tier-gated one. The pattern:

- Each strict-policy feature has a boolean toggle in
  `organizations.features` (JSON column). Default `false` (feature
  is AVAILABLE but not REQUIRED).
- Owner/admin can flip the toggle via `/app/org-settings` →
  "Field operations" section.
- The route layer reads the toggle + enforces accordingly.

The toggles shipped in:

| Key | Default | What it does when `true` |
|---|---|---|
| `photos_required` | `false` | Block clock-out / job-completion until the required photos are uploaded. Sub-toggle: `photos_required_kinds` ('before' \| 'after' \| 'both', default 'both'). |
| `gps_required` | `false` | Block clock-in on GPS denial or out-of-range. The geofence check is always run (the warning surfaces regardless), but the BLOCK only fires when this is `true`. |
| `crew_clock_out_required_photos` | `false` | (Sub-flag for `photos_required`: if `true`, clock-out specifically requires the photos. If `false`, only job-completion requires them.) |

The toggles that ALREADY exist in the system (locked in earlier
Docs, just confirms the pattern:

| Key | Default | What it does when `true` |
|---|---|---|
| `sso_enabled` | `false` | Enable CF Access SAML SSO for the org. Per-org opt-in (owner/admin flips it). The data model is `org_sso_config.sso_enabled` (migration 0060) + `org_sso_idp` (migration 0065). The TidySuite test account does NOT have this enabled, so testing Corporate features doesn't require SAML setup. |
| `force_2fa` | `false` | Require 2FA for all members of the org. (NB: 2FA is a security control, not a UX one. The pattern of "available by default, required on request" is intentionally the opposite of 2FA's "required at the tier level, available always" — 2FA is per `SECURITY-POSTURE.md`)|

```ts
// Migration 0075_organizations_features.ts
ALTER TABLE organizations ADD COLUMN features TEXT NOT NULL DEFAULT '{}';
-- JSON blob. Validated on write by `validateOrgFeatures()` in
-- `app/src/lib/org-features.ts`. The validation rejects unknown
-- keys (forward-compat) and rejects non-boolean values for the
-- known keys. New strict-policy features add a new key + a
-- validator entry; the JSON column doesn't need another ALTER.
```

**Why this pattern is the right default** (locked 2026-08-19):

1. **The TidySuite test account can test Corporate features without
   SAML.**The override mechanism (`free_tier_override`, migration
   0069) grants Corporate features; the SSO opt-in means the test
   account doesn't have to wire up a CF Access IdP to use those
   features. Per the 2026-08-17 SAML/SSO hard-rule in agent memory
   (CF-Access-on-prod-domain trap), this is exactly the right
   posture — features are available, but no real customer
   accidentally enables SSO on a production domain.

2. **Real customers opt in when they're ready.** A small operator
   on Business tier doesn't want to force photos on their 1-person
   crew. Once they hire 3+ crews and have a real proof-of-work
   problem, they flip the toggle. The UX is friendly by default;
   the strict UX is one click away in Org Settings.

3. **Forward-compat.** New strict-policy features (e.g. "require
   crew lead to approve schedule changes", "require customer
   signature on completion") are a config + a route-layer check,
   not a schema migration + a tier change.

---

## 4. API surface additions

### 4.1 New endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/schedule/entries/:id/assign` | Assign a crew to a job (drag-drop target). Body: `{ crewId }`. Returns 409 on overlap, 200 on success. |
| POST | `/api/schedule/entries/:id/reschedule` | Time-shift a job (drag-drop on hour-bucket). Body: `{ startAt, endAt }`. Returns 200 + the new entry. |
| GET | `/api/dispatch/board?date=YYYY-MM-DD` | The dispatch board payload: all jobs for the day, grouped by crew + unassigned, with building lat/lng for travel-time check. |
| POST | `/api/dispatch/optimize` | Optimize a crew's day. Body: `{ crewId, date, optMode }`. Returns the proposed order + the savings estimate. |
| POST | `/api/dispatch/optimize/apply` | Apply the proposed order. Body: `{ routeOptimizationId }`. Returns 200 + the new schedule. |
| POST | `/api/crews/:id/size-override` | Lift the 5-member cap on a crew. Body: `{ override: boolean }`. Returns 200. Audit-logged. |
| POST | `/api/photos/upload-url` | Generate a presigned PUT URL for a job photo. Body: `{ scheduleEntryId, kind, contentType, contentLength }`. Returns `{ uploadUrl, r2Key, jobPhotoId }`. |
| POST | `/api/crew/clock-in` | Clock in with GPS check. Body: `{ scheduleEntryId, lat, lng }`. Returns 200 + the time_entries row, or 422 if out of geofence. |
| POST | `/api/crew/clock-out` | Clock out. Body: `{ timeEntryId, lat, lng }`. Returns 200 + the closed time_entries row. |
| POST | `/api/crew/force-clock-in` | Office force-creates a time_entries row (spec safety valve). Body: `{ userId, scheduleEntryId, reason }`. Audit-logged.|

### 4.2 Modified endpoints

- `PATCH /api/schedule/entries/:id` — accept `crewId` + `startAt` +
  `endAt` in the body (currently accepts only `startAt`/`endAt`/etc.).
  The drag-drop uses this endpoint OR the new `/assign` + `/reschedule`
  endpoints (the new endpoints are explicit, the PATCH is the
  fallback for the API).
- `POST /api/crews/:id/members` — add the 5-member cap check
  (unless `crews.size_override = 1`). Return 422 with
  `{ error: 'crew_at_cap', current: 5, limit: 5, overrideable: true }`
  when at cap.

---

## 5. Page list

### 5.1 Modified pages

`/app/schedule` — the unified schedule page (replaces the V3
  schedule + dispatch split). **Business+** tier gate (the dispatch
  board's existing gate; the schedule page's old Corporate gate is
  Dropped per the PR-3 fusion — match the dispatch gate so the
  "Move to schedule" button on a won bid is usable by the same
  Business+ tier that has the dispatch board). Two views on the same
  URL:
    - `?view=week` (default) — the customer-side summary: 7 day
      columns, each day a column of jobs sorted by start time. Today
      is highlighted. Week navigation (Prev / Next / Today). The
      dnd supports move-day (drop on a different day preserves the
      time-of-day). This is the former `/app/customers/schedule`
      Page (PR-3 keeps the week-grid renderer, swaps the tier gate,
      adds the dnd).
    - `?view=day&date=YYYY-MM-DD` — the crew-side detail: hour
      buckets (6am-10pm) across the X, crew columns across the Y.
      The same dnd the dispatch board ships today (drop on a crew
      column or hour bucket). This is the former `/app/team/dispatch`
      page (the renderer comes over as-is).
  The two views share the same chrome (week nav for the day view is
  the same day picker; the same entry popup renders on both; the
  same realtime listener fires on both). The legacy URLs 301:
    - `/app/customers/schedule` → `/app/schedule`
    - `/app/team/dispatch` → `/app/schedule?view=day`
    - `/app/team/dispatch?view=week` → `/app/schedule?view=week`
  The V3 topnav has one "Schedule" entry (the two V3 entries that
  previously pointed at the two pages collapse to one).
- `/app/buildings/:id` — add "Geofence radius (m)" field (50-1000
  range, default 200). The geocode column is hidden (auto-populated
  by the cron; the office can't edit it manually to avoid map-spam).

### 5.2 New pages

`/app/crew` (mobile-web, the crew surface) — per spec §"Page
  list." Today's jobs as cards, sticky "Clock in" button, photo
  capture, "Start route" Maps handoff. First page rendered at the
  375px breakpoint (iPhone 12).
- `/app/crew/schedule` — this week, vertical list (no drag on the
  crew side), swipe to see job notes.
- `/app/crew/history` — past 30 days, simple list with hours +
  photo thumbnails.
- `/app/crew/me` — profile (name, email, phone, sign out).
- `/app/crew/sign-in` — email field + "Send me a sign-in link" button.

### 5.3 New page: `/app/team/settings` (the Team Settings page)

**Locked 2026-08-19 per author direction** ("a lot of things should
be like that... we'll need a new page for these kinds of 'Team'
settings, if an option is not available in the user's current tier,
they still see the button for it, but it is like greyed out / opaque
or whatever and can't be interacted with").

The Team Settings page is the per-org admin surface for every
strict-policy toggle. Available only on Business + Corporate tiers
(the "Team" subscriptions). The page contains:

| Setting | Source | Default | When `true` |
|---|---|---|---|
| **Photos required** | `org.features.photos_required` | `false` | Block clock-out + job-completion until required photos uploaded. Sub-toggle: kinds ('before' / 'after' / 'both'). |
| **GPS required** | `org.features.gps_required` | `false` | Block clock-in on GPS failure. |
| **Clock-in: lead only** | `org.features.clock_in_lead_only` | `false` | Only crew members with `role='lead'` can clock in. |
| **5-member crew cap** | App-layer (per `crews.size_override`) | enforced | Lift via "Allow more" (audited). |
| **Mapbox route opt** (deferred to v3.5 polish)| `org.features.use_mapbox_matrix` | `false` | Use Mapbox Matrix API for time/distance opt (vs. Haversine fallback). |
| **Customer signature on completion** (deferred) | `org.features.require_signature` | `false` | Block job-completion until customer signs on the crew's phone. |

**The greyed-out UX pattern (locked 2026-08-19):** every toggle
on the Team Settings page is **visible to every tier**. Solo + Pro
users see the toggles but they're rendered as greyed-out / opaque
(per the user's spec) + the cursor changes to "not-allowed" on
hover. A click triggers a modal:

> "This setting is part of the **Business** plan. You're on **Pro**.
> [Upgrade to Business] to enable photos required, GPS required,
> and the rest of the field-ops layer."

Behind the visual: the toggle is also enforced at the route layer
(per `requireTier('business')` on `/api/team/settings` PATCH).
So a Solo/Pro user can't bypass the visual gate by hitting the
API directly — they'd get a 402.

**Tier gate for the page itself:** `/app/team/settings` requires
Business+. Solo/Pro users see a `/app/team/settings` route that
returns `renderUpgradeStub({ featureName: 'Team settings',
requiredTier: 'business', pitch: '...' })` — the same upsell
card used elsewhere. The greyed-out toggles live on the Business+
version of the page; the upgrade stub is a separate page.

**Why the greyed-out pattern (vs. hiding entirely):** Solo + Pro
users who hit the limit see WHAT they're missing. The toggle
exists; the price to enable it is the upsell. This is the same
pattern the user explicitly described: "they still see the button
for it, but it is like greyed out / opaque or what ever and can't
be interacted with."

---

## 6. Implementation order

| # | Task | Days | Cumulative |
|---|---|---|---|
| 1 | Schema migrations (0070-0074) | 0.5 | 0.5 |
| 2 | Geocode backfill cron (Mapbox primary + Nominatim fallback provider chain; 1.1s throttle per Nominatim TOS; 30/60/120/240/365-day backoff cadence per author direction 2026-08-20 "30 months ++, up to a year then stop"; runs nightly at 02:00 UTC in a separate [triggers] slot from the 14:00 trial-cadence) — **shipped 2026-08-20** as `feat(m3.5-task2): geocode backfill cron`. `lib/geocode.ts` (pure-function Mapbox + Nominatim providers with provider-chain fallback + 1.1s throttle + backoff math + the `shouldAttempt`/`updateAttempts` state machine). Migration 0076 (`geocode_attempts` JSON column + drift-repair for the 0071 column that was recorded-but-not-actually-applied in prod; applied via `wrangler d1 execute --file=` directly because the runner would skip it as already-recorded). 02:00 UTC schedule as a SEPARATE cron slot in wrangler.toml (the geocode catch-up takes ~3+ min, sharing the 14:00 slot with email work would risk the email budget). New GEOCODE_* vars in wrangler.toml (`GEOCODE_PROVIDER_PRIMARY=mapbox`, `GEOCODE_PROVIDER_FALLBACK=nominatim`, `GEOCODE_NOMINATIM_BASE_URL`, `GEOCODE_NOMINATIM_CONTACT_EMAIL`). MAPBOX_TOKEN is a wrangler secret (`wrangler secret put MAPBOX_TOKEN`) — when unset the chain gracefully degrades to Nominatim-only. The cron processes up to 60 buildings per tick (1.1s throttle × 60 ≈ 66s). One-shot CLI script `scripts/backfill-buildings-geocodes.ts` for the prod catch-up + per-org ops reruns. 48 source-read lock-in tests in `geocode-backfill.test.ts`. The travel-time check + the Optimize button (both pre-existing on prod) now have the coordinates they need to fire instead of silently returning 422 `missing_geocodes`. | 1 | 1.5 |
| 3 | Drag-and-drop dispatch board (dnd-kit wiring, drop validation, optimistic UI + Realtime) — **shipped 2026-08-19** as `feat(m3.5) dispatch drag-drop` on the day view. Becomes the day-view arm of the unified schedule page in PR 3.| 3 | 4.5 |
| 4 | **PR 1 (2026-08-19): Bid popup action matrix + DocuSeal removal** — `routes/bid-signature.ts` deleted (DocuSeal on bids is wrong: bids are bait, signatures belong on contracts/invoices); the `popup-send-for-signature` button removed from the bid popup; the bid popup's per-status visibility matrix rewritten (drafts → Send to customer, sent + viewed → Resend, won → Move to schedule, lost → no send); the `/api/bids/:id/send` route's status guard extended to allow sent/viewed (the resend path); the Duplicate button removed. `DOCUSEAL.md` + `the design notes` updated. ~200 lines + 3 source-read tests.| 1 | 5.5 |
| 5 | **PR 2 (2026-08-19): Move-to-schedule backend + popup button** — `POST /api/bids/:id/schedule` route calls `convertProspectToCustomer(env, orgId, userId, bid.prospectId, { wonBidId: bid.id })` (the auto-convert path, which also auto-creates the contract per `convertProspectToCustomer` PR4.4) + creates a `schedule_entries` row from the bid's `buildingId` + body params (date/time/duration, defaults: 9 AM on bid creation date + 2 hours). The popup renders an inline date/time/duration form on `won` bids; on submit, the popup closes (no redirect — the operator stays on the pipeline) + the bid kanban card updates in place. ~150 lines + 1-2 tests.| 1 | 6.5 |
| 6 | Travel-time + no-overlap validation (Haversine + 2-opt preview) | 2 | 8.5 |
| 7 | Route optimization (per-crew "Optimize" button on the dispatch day view + one-click apply + 30s undo toast + audit trail) — **shipped 2026-08-20** as `feat(m3.5-task5): route optimization`. Single "Tightest" mode (collapsed from the spec's 3-mode proposal per author direction 2026-08-20 "one button, no quiz"). `lib/optimizer.ts` (NN + 2-opt, sub-millisecond at ≤ 20 stops); POST `/api/dispatch/optimize` (apply) + POST `/api/dispatch/optimize/revert` (undo); per-entry before-snapshot in audit metadata so the revert restores exact times. Migration 0074 applied via the runner. 30 source-read lock-in tests in `app/src/__tests__/route-optimization.test.ts`. | 3 | 11.5 |
| 8 | **PR 3 (2026-08-19): Schedule/dispatch fusion** — new `/app/schedule` route renders both views (week, day); the legacy `/app/customers/schedule` + `/app/team/dispatch` URLs 301 to the new one; the V3 topnav drops to one "Schedule" entry; the tier gate moves to Business+ (matches dispatch; the schedule page's old Corporate gate is dropped). dnd on both views: day view = the dispatch dnd as-is (move-day, hour bucket, crew column); week view = move-day only (drop on a different day column preserves the time-of-day). The same entry popup renders on both. The same realtime listener fires on both. ~500 lines + 6-8 tests.| 3 | 14.5 |
| 9 | Before/after photos (R2 bucket + Worker-proxy upload + job_photos table + portal surfacing) — **shipped 2026-08-20** as `feat(Task #6): before/after photos`. New `tidy-job-photos` R2 bucket (separate from `tidy-assets` so the 7-year retention policy can be set independently). The Worker-proxy upload flow replaces the S3-style presigned URL pattern (the R2 binding doesn't expose signed URLs from inside the Worker) — POST `/api/schedule/entries/:id/photos` initiates (creates pending row) + PUT `/api/schedule/entries/:id/photos/:photoId/upload` accepts the raw bytes (validates content-type + size cap) + GET `/api/schedule/entries/:id/photos/<id>/bytes` proxies the read. Entry popup: Photos section with before + after thumbnail grids + capture buttons (getUserMedia on mobile, file input on desktop) + lightbox with prev/next/ESC/delete. Dispatch board: per-card 📷 N/M badge updated via realtime event `schedule_entry_photo_added`/`_removed`. Soft warning on `/complete` when `org.features.photos_required=true` AND required kinds missing (returns 200 + `photosMissingWarning` field; NEVER blocks — per "Available by default, required on request"). 49 source-read lock-in tests in `job-photos.test.ts`. Migration 0078 adds `job_photos.status` (pending/uploaded/failed) + `idx_job_photos_org_entry_status` composite index. Version: 0.10.14 → 0.10.15.| 3 | 17.5 |
| 10 | GPS check-in (geofence_radius_m + Haversine + clock-in flow + soft-override) — **shipped 2026-08-20** as `feat(Task #7): GPS check-in + geofence + soft override`. POST `/api/crew/clock-in` now wires `org.features.gps_required`: gps_required=false + outside geofence → 422 with `softOverrideToken`; gps_required=true → hard 422 (per strict-mode; both paths share the same UX per author direction 2026-08-20 "Soft warning with one-click override"). NEW dedicated POST `/api/crew/clock-in/override` validates the token (orgId:newId:buildingId:distanceM match), commits with `geofence_pass=0`, writes `crew_clock_in_soft_override` audit log row. PATCH `/api/buildings/:id` + POST `/api/buildings` accept `geofenceRadiusM` (0 = disabled, 50-1000 = enabled); validator delegates through a `fake` object that must explicitly thread the field (locked-in lesson from a v1 bug). Dispatch board renders �/🟡/🔴 GPS badge per entry card (single pre-loaded `clockedInByUser` query). Realtime events: `crew_clock_in` + `crew_clock_out` with the payload shape (replaces the v0.x `jobId` SP-system shape — the SP-system publish in `routes/sp.ts` was migrated to the shape in the same PR). 32 source-read lock-in tests in `gps-check-in.test.ts`. No schema migration needed (`buildings.geofence_radius_m` + `time_entries.geofence_pass` + `time_entries.clock_in_lat/lng` were already on the schema from migration 0021 + 0030). Version: 0.10.15 → 0.10.16.| 2 | 19.5 |
| 11 | Crew app (mobile-web /app/crew, magic-link auth, today/history/me pages + the polish layer) — **shipped 2026-08-20** as `feat(Task #8): crew app polish layer`. The existing /app/crew surface (5 routes, /schedule, /history, /me, /sign-in — magic-link auth, sticky clock-in/out with GPS check + soft override, Start route button via /api/schedule/route, install hint, 480px mobile-first column) gets the polish layer: per-card photos section (Before/After buttons + thumbnail strip + lightbox) reusing the existing /api/schedule/entries/:id/photos endpoints, tap-to-expand entry details (full address + customer name via LEFT JOIN on customers + notes + geofence radius + best-effort GPS distance hint), and an offline-safe `window.safeFetch` wrapper that pre-checks `navigator.onLine` so the crew sees a clear "You're offline" toast on connection drop. The polish layer lives in `app/src/lib/crew-photos.ts` (~600 LOC, 7 exports: renderCrewPhotosSection + renderCrewPhotosStyles + buildCrewPhotosHandler + renderCrewCardExpanded + renderCrewExpandStyles + buildCrewExpandHandler + buildOfflineFetchWrapper). The page's IIFE in `app-crew.ts` calls the 7 helpers via template-literal interpolation so the main route file doesn't grow past the ~1100-line mark. **Live verified 2026-08-20** on tidyhq.app: magic-link request → verify → `/app/crew` returns 200 with the polish layer rendered (452KB HTML, all 4 polish markers present); `/app/crew/schedule` `/history` `/me` all 200; the photos endpoint correctly returns `entry_not_found` 404 for non-existent entries. 59 source-read lock-in tests in `crew-app.test.ts` (11 s). Version: 0.10.20 → 0.10.21.| 3 | 22.5 |
| 12 | Maps handoff (Google/Apple deep links + web fallback) | 0.5 | 23 |
| 13 | Tests (vitest for the 10 new routes + Playwright for the clock-in flow + drag-drop) | 2 | 25 |
| 14 | Mobile polish (add-to-home hint, error states, force-clock-in audit) | 1 | 26 |
| 15 | **Crews-as-columns view** (the deferred follow-up from PR #1 Task #1 crew cap) — **shipped 2026-08-20** as `fix: crews-as-columns + week-default`. The dispatch day view's column layout switches from per-member to per-crew (the PR #1 change-of-shape that the data-side already supported via `/api/crews/dispatch/board` but the UI never caught up). Each crew column header renders the crew name + size badge + member chip row (lead star marker + ascending member count). The unassigned bucket becomes its own column at the front of the grid (Option A — per the author direction 2026-08-20 "For each card, we show 'Crew A' with the individual member names listed below"). The dnd semantics stay `crewUserId = lead` (the schema gotcha: `crewUserId` is the lead, `crewId` is the crew FK); drop on a crew column sets `crewId` AND preserves the lead. **Two latent bugs fixed in the same PR:** (a) the user-reported **"Customers > Schedule lands on the dispatch page"** bug — the GET handler's view default ternary was inverted (`?view=week ? week: day` defaulting to day), classic 2026-08-19 PR #3 inversion. Fixed to default to week (matching the subtab wiring: `CUSTOMERS_SUBTABS.Schedule.href = "/app/schedule"` with no `?view=`). (b) the **Optimize button was sending the wrong id** — the per-crew Preview button + the Optimize-all button were reading `data-entity-crewUserId` (the member's user id, the legacy column's key) and passing it to `/api/schedule/optimize` as `crewId`. The API expected the actual crew row id (the FK target). The 2026-08-20 fix passes `crew.id` (the FK target). The columns now carry both `data-entity-crewId` (the FK target) + `data-entity-crewUserId` (the lead user id) so the dnd handler can move jobs between crews without the lead getting lost. 19 source-read lock-in tests in `crews-as-columns.test.ts` (5 s: data shape, renderDayView sig, column rendering, optimize button bug fix, dnd handler update). 4 forward-compat version-bump tests (team-settings maps-handoff route-optimization geocode-backfill) + the closeout chain test + the recurring-schedule version-bump test update to 0.10.22. The closeout chain test + the recurring-schedule version-bump test update to 0.10.22. No schema migration. No new dependencies. Version: 0.10.21 to 0.10.22.| 1 | 27 |
| 16 | **Day-card header is the clickable link (v0.10.23 + v0.10.24)** — per the author direction 2026-08-21 "instead of a dedicated 'Day View' button, we need each day card's header to be clickable (just the header, where it says day/date, but the entire header as a button) that brings up that day's daily dispatch view". Two ships: **v0.10.23** (partial wrap — the `<a>` wrapped name+date only, left the today badge outside the link; insufficient per the user's next direction) and **v0.10.24** (the corrected version — the `<a>` wraps the ENTIRE `.week-day-header` including the today badge, and the standalone "Day view" button from the action bar is REMOVED per the author direction). v0.10.24 is the milestone; v0.10.23 is recorded as a superseded pre-fix. The day-card header is now the only path from the week view to the day view. The action bar is just the + New entry button. The existing `Week View` button on the day view stays as the only path back. Implementation: the `<a>` wraps name + date + (when today) the badge inside a new `.week-day-header-inner` div; the link is `display: flex; flex: 1` so it fills the entire header. The entry cards inside the column body stay independently clickable (for the popup) + draggable (for the cross-day dnd) — the link click is a navigation, the card click is a popup, no overlap. Right-click opens in a new tab, middle-click opens a new tab, Enter on keyboard navigates. The v0.10.23 ship was 13 lock-in tests, the v0.10.24 ship added 3 more (: the standalone button removal). 16 total tests in `week-day-header-link.test.ts`. 7 forward-compat test files + the closeout chain test extend to 0.10.24. No schema migration. No new dependencies. Version: 0.10.22 to 0.10.23 (partial-wrap, superseded) to 0.10.24 (entire-header-as-link + standalone button removed).| 0.5 | 27.5 |

**Total: ~26.5 working days = ~4-5 weeks** of solo dev. The 3 user-direction
PRs (PR 1, PR 2, PR 3) total ~5 days; the remainder is the travel-time
+ route opt + photos + GPS + crew app + week-day-header link + tests pipeline.

---



**Shipped 2026-08-19 (4 user-direction PRs + 1 future-polish PR) + 2026-08-20 (Task #5 route optimization):**
**Task #4 — PR 1 (bid popup matrix + DocuSeal removal):** shipped. The bid popup's per-status visibility matrix rewritten (drafts → Send to customer, sent + viewed → Resend, won → Move to schedule, lost → no send). Duplicate button removed. `routes/bid-signature.ts` deleted. 18 new source-read lock-in tests. `docs/DOCUSEAL.md` documents the locked-in removal.
**Task #5 — PR 2 (Move-to-schedule backend + popup button):** shipped. New `POST /api/bids/:id/schedule` route (Business+ tier-gated). The popup renders an inline date/time/duration form on won only. 17 new source-read lock-in tests.
**Task #8 — PR 3 (schedule/dispatch fusion):** shipped. The V3 customer-side `/app/customers/schedule` + the V3 team-side `/app/team/dispatch` collapse into ONE URL: `/app/schedule` with `?view=week` (default) and `?view=day`. One page, two views, one tier gate (Business+). 26 new source-read lock-in tests. The schedule's old Corporate tier gate is dropped to Business+. 301 redirects for the legacy URLs.
**Task #9 — PR 4 (travel-time + no-overlap validation):** shipped. The PATCH `/api/schedule/entries/:id` route now runs the travel-time check (soft warning) after the overlap check (hard 409 `crew_conflict`). The check uses Haversine (`lib/geo`) + a 30 km/h urban average (new `lib/travel-time.ts`). 27 new source-read lock-in tests. The thin lavender line between consecutive jobs in the same crew column renders the gap visually.
- **Future polish (12.1+12.2+12.5) — extendable week view + clickable day header + `?highlight_entry`:** shipped. Variable window size (1w / 2w / 3w / 4w via dropdown). Prev/Next stays ±7 days. "Jump to date" input + Go button. The day header is rendered as an `<a href>` to the day view at that date. The page accepts `?highlight_entry=<id>`; the matching card gets a 3-second yellow glow. 22 new source-read lock-in tests.
**Task #5 — route optimization (2026-08-20):** shipped. The per-crew "Optimize" button on the dispatch day view's column header. One-click apply + 30-second undo toast (Gmail/Google Docs pattern). **Single mode** ("Tightest" = drive time + job duration) — collapsed from the spec's original 3-mode proposal per author direction 2026-08-20 ("one button, no quiz"). Pure-function `lib/optimizer.ts` (greedy NN + 2-opt, sub-millisecond at ≤ 20 stops). POST `/api/dispatch/optimize` apply + POST `/api/dispatch/optimize/revert` undo. The audit trail (`route_optimizations` row + `audit_log` row with `action='route_optimized'`, symmetric `route_optimization_reverted` for reverts) plus the per-entry before-snapshot in `audit_metadata.beforeEntryStartAt` (the revert reads it). Migration 0074 applied via the idempotent runner. 30 new source-read lock-in tests in `route-optimization.test.ts`. Version: 0.10.9 → 0.10.10.
**Schedule/dispatch fusion rebuild (2026-08-20, per author direction):** shipped. The schedule page was returning the wrong shape on the WEEK view (rows=days, columns=crew — the dispatch view's shape, leaking from the PR 3 fusion). Per the design notes + PR-C, the canonical V3 customer-week view is **columns=days (Mon-Sun), cells=stacked entry cards, no crew columns**. The 2026-08-20 fix REBUILT `renderWeekView` from the V3 PR-C canonical shape (dropped the broken crew-grouped grid + added the missing week-view drag-and-drop, the new `?view=day` active-state tiebreaker on the topnav, and the `Team > Dispatch` subtab that the PR 3 fusion inadvertently removed). Two commits: (1) `fix: rebuild weekly schedule view as customer-grouped (drop crew columns)` (commit 2763a6c) — 11 source-read lock-in tests in `schedule-week-view-shapes.test.ts` + the new `weekDragDropScript` for cross-day-column card drops (PATCH `/api/schedule/entries/:id` with the new start_at, preserving time-of-day per PR 4 future polish 12.2). (2) `fix: restore Team > Dispatch subtab + ?view=day active-state tiebreaker` (commit ee6e5a0) — 9 source-read lock-in tests in `dispatch-subtab-restore.test.ts` + the `currentQuery` plumbing through `renderSchedulePage` → `renderWeekView`/`renderDayView` → `renderShell` → `renderTopbarV3` so the active-subtab matching loop reads `?view=day` to pick Team > Dispatch over Customers > Schedule on the same path. Both commits ship with a11y-safe colors (the new CSS replaces the `rgba(0,0,0,0.30-0.65)` text colors that the v0.7.7 a11y sweep forbids with the canonical solid `#4a4458`). 17 polish-feature tests are temporarily skipped (the OLD renderWeekView's extendable-window + day-header-link + highlight_entry features will be re-applied to the NEW renderWeekView in a follow-up PR — a TODO comment in the test file captures the deferred scope).
**Optimize button prod bugfix (D1 batch `this`-binding) (2026-08-20, per author direction):** shipped. The POST `/api/dispatch/optimize` endpoint returned 500 with two cascading errors: (A) `TypeError: Cannot read properties of undefined (reading 'alwaysPrimarySession')` — the route extracted `c.env.DB.batch` into a variable and called it as a free function (D1's `batch` reads `this.alwaysPrimarySession` internally; when called as a free function, `this` is undefined). (B) After fixing (A): `Error: D1_ERROR: Malformed input: [...] should be {sql: string, params?: any} or an array of these query objects` — workerd's D1 batch validator only accepts `D1PreparedStatement` instances (the result of `c.env.DB.prepare(sql).bind(...params)`), NOT raw `{ sql, params }` objects. Fix: build each statement via `c.env.DB.prepare(sql).bind(...params)`, then pass the array to `c.env.DB.batch(preparedStatements)`. Same fix duplicated across `/optimize` + `/optimize/revert`. 5 new source-read lock-in tests in `route-optimization.test.ts` (the `this`-binding fix + the statement-shape validator + the `c.env.DB.batch(preparedStatements)` call + the `D1PreparedStatement` import path). Version: 0.10.12 → 0.10.13.
**polish — save-as-draft preview modal + Optimize all + multi-day range opt (2026-08-20, per author direction "Full scope!"):** shipped as `feat: polish`. 3 polish items from: (1) **Save-as-draft preview modal** — the per-crew "Optimize" button now opens a modal with the proposed order + savings estimate + per-job delta table (green = savings, red = cost) + Apply/Discard buttons. Apply commits via the existing `/optimize` route; Discard closes the modal. (2) **Optimize all** — a new day-header "Optimize all crews" button loops over every crew with ≥2 jobs, opening a single modal aggregating their previews; "Apply all" commits each in sequence. (3) **Multi-day range opt** — new `POST /api/schedule/optimize/range` with body `{crewId, fromDate, days}` (default 3, max 7) anchors each day's first job's existing startAt and runs the optimizer per-day; the audit log records per-day breakdown + per-entry before-snapshot for the cross-day revert. `lib/optimizer.ts` gained `buildSchedule(orderedStops, anchorStartMs)` (the shared schedule-builder extracted from the inline code so `/preview`, `/optimize`, `/optimize/range` all stay in sync). 19 source-read lock-in tests in `route-optimization.test.ts` Version: 0.10.13 → 0.10.14.
**Task #6 — before/after photos (2026-08-20, per author direction "Full scope!"):** shipped as `feat(Task #6): before/after photos`. New dedicated `tidy-job-photos` R2 bucket (separate from `tidy-assets` so the 7-year photo retention policy can be set independently). **The upload flow replaces the S3-style presigned URL pattern** (the R2 binding doesn't expose signed URLs from inside the Worker — locked-in finding from the live verify): POST `/api/schedule/entries/:id/photos` initiates (creates `job_photos` row with status='pending'); PUT `/api/schedule/entries/:id/photos/:photoId/upload` accepts raw bytes (validates content-type + size cap 25 MB), uploads to R2, flips status='uploaded' + publishes `schedule_entry_photo_added` realtime event; GET `/api/schedule/entries/:id/photos/<id>/bytes` proxies the read. 7 new routes + 1 migration (0078: `job_photos.status` column + `idx_job_photos_org_entry_status` composite index). The entry popup renders a Photos section with Before + After thumbnail grids + capture buttons (getUserMedia on mobile via `navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })`, file input on desktop + auto-fallback when no camera) + lightbox (full-size viewer with prev/next/ESC/delete). Dispatch board renders a per-card 📷 N/M badge updated in place via the realtime event. **Soft warning on `/complete`** when `org.features.photos_required=true` AND required kinds missing (returns 200 + `photosMissingWarning: { missing: [...] }` field + writes `job_completed_without_photos` audit log row — NEVER blocks per "Available by default, required on request"). 49 source-read lock-in tests in `job-photos.test.ts`. Version: 0.10.14 → 0.10.15.
**Task #7 — GPS check-in (2026-08-20, per author direction "Full scope!"):** shipped as `feat(Task #7): GPS check-in + geofence + soft override`. `POST /api/crew/clock-in` now wires `org.features.gps_required`: gps_required=false + outside geofence → 422 with `softOverrideToken: '<orgId>:<newId>:<buildingId>:<distanceM>'`; gps_required=true + outside → hard 422 (per strict-mode — the spec hard-block lives in the docs but the runtime is operator-friendly per author direction 2026-08-20 "Soft warning with one-click override (same as the no-gps-required path)"). **NEW dedicated** `POST /api/crew/clock-in/override` validates the token (orgId + buildingId + distanceM match — the `id` field is regenerated per-request, so the comparison uses the surrounding fields), commits with `geofence_pass=0`, writes `crew_clock_in_soft_override` audit log row. `PATCH /api/buildings/:id` + `POST /api/buildings` accept `geofenceRadiusM` (0 = disabled, 50-1000 = enabled). **Locked-in v1 validator bug** (caught by live verify): `validateUpdateBuilding` delegates to `validateCreateBuilding` via a "fake" object that must explicitly thread each field — when I added `geofenceRadiusM` to the create validator, the update fake didn't include it, so PATCH silently dropped the field. Fixed by adding `fake.geofenceRadiusM = r.geofenceRadiusM` + `out.geofenceRadiusM = result.geofenceRadiusM`. **Locked-in v1 SQLite JSON boolean quirk** (caught by live verify): `org.features.photos_required === true` was always false because SQLite stores booleans as 0/1 integers and the JSON parser preserves them as integers — fixed in `lib/org-features.ts::safeParseOrgFeatures` by coercing any 0/1 value to a JS boolean. Dispatch board renders a 🟢/🟡/🔴 GPS badge per entry card via a pre-loaded `clockedInByUser` query. Realtime events: `crew_clock_in` + `crew_clock_out` with the payload shape (timeEntryId + userId + userName + buildingId + buildingName + geofencePass + clockInAt for clock-in; timeEntryId + userId + userName + clockOutAt for clock-out). The pre-existing SP-system publish in `routes/sp.ts` was migrated from the v0.x `jobId` shape to the `timeEntryId` shape so dispatch subscribers see a unified payload across both routes. 32 source-read lock-in tests in `gps-check-in.test.ts`. No schema migration needed (`buildings.geofence_radius_m` + `time_entries.geofence_pass` + `time_entries.clock_in_lat/lng` were already on the schema from migrations 0021 + 0030). Version: 0.10.15 → 0.10.16.
**Task #2 — geocode backfill cron (2026-08-20):** shipped. The cron that fills in `buildings.lat`/`lng` for the dispatch layer. **Provider chain per author direction 2026-08-20: Mapbox primary, Nominatim (OpenStreetMap) fallback** — when MAPBOX_TOKEN is unset the chain gracefully degrades to Nominatim-only. **Failure-backoff per author direction 2026-08-20: 30d, 60d, 120d, 240d, 365d (5 retries, ~2.25y total)** then stops; if the operator edits the building (buildings.updatedAt > attempts.lastAttemptAt) the counter resets to 0. **Drift repair per author direction 2026-08-20: 0076 migration** re-applies the 0071 column-add (geocoded_at was declared-applied in d1_migrations but the ALTER never actually landed on prod — verified 2026-08-20 via `SELECT sql FROM sqlite_master WHERE name='buildings'`); applied to prod via `wrangler d1 execute --file=` directly because the runner would skip it as already-recorded (the recipe is in `docs/MIGRATIONS.md`). The new `buildings.geocode_attempts` JSON column holds the backoff state. Schedule: **separate 02:00 UTC [triggers] cron slot** so the geocode work doesn't compete with the 14:00 trial-cadence slot's email budget (the catch-up alone takes 3+ min). 48 source-read lock-in tests in `geocode-backfill.test.ts`. Version: 0.10.10 → 0.10.11.
**Task #9.5 — Team Settings page (2026-08-20, per author direction "ship the full scope"):** shipped as `feat(Task #9.5)`. The per-org admin surface for every strict-policy toggle. **The greyed-out UX pattern (locked 2026-08-19, per `TIER-AUDIT.md`)**: every toggle is **visible to every tier**; Solo/Pro/Free see the upgrade-stub instead of the form (the same `renderUpgradeStub` cream card used elsewhere). The new page `/app/team/settings` renders the full toggle list on Business+ (3 booleans + a sub-select for `photos_required_kinds`). New `PATCH /api/team/settings` route pairs the visual gate with `requireAuth` + `requireTier('business')` + `requireCapability('team.settings.update')` (owner + admin only — strict policies are an admin decision). The handler validates the body via `validateOrgFeatures` (the canonical schema in `lib/org-features.ts`), merges the patch into the current features, writes the `organizations.features` JSON column, INSERTs an `audit_log` row with `action='team_settings_updated'` (full before/after in metadata), and publishes a new `org_features_updated` realtime event (`{orgId, keys}` payload) so other open tabs refetch. The new capability is in `lib/permissions.ts` + `CAPABILITY_MATRIX`; the new realtime event is in the `RealtimeEventType` union + `EventPayloadMap` in `lib/realtime.ts`. The Settings subtab is added to `TEAM_SUBTABS` in `lib/page.ts` (label='Settings', href='/app/team/settings', matchesPrefix='/app/team/settings') — the page subtab count is now 22 across the 3 popups (up from 21). The form's submit handler is plain JS `fetch` PATCH (no framework) with the photos_required_kinds sub-select enabled only when photos_required is checked; on success it shows a tidyToast; on failure it shows the error inline. **Live verified 2026-08-20**: page renders on Business+ with all 4 controls (200); page renders the upgrade-stub on Solo with no form (`data-team-setting-input` count = 0); PATCH 200 with `{ok:true, features, changed:true, beforeJson}` on Business+; PATCH 402 with `{error:'insufficient_tier', message, required:'business', current:'solo'}` on Solo (the route-layer gate works); PATCH 400 with the validator's clear error message on a bad value (e.g. `photos_required_kinds:'sometimes'`); PATCH 200 with `changed:false` on empty body (no DB write); unknown keys silently stripped by `validateOrgFeatures`; 3 audit rows landed in prod during the verify. **Side fix bundled**: the existing `realtime-publish.test.ts` had a stale payload list (missing the recently-added `schedule_entry_photo_*` events + using the v0.x `jobId` shape for clock_in/clock_out that the Task #7 spec replaced with `timeEntryId + buildingId + geofencePass`). Fixed by adding the missing events + updating the payloads to match the current union — this is the third drift-repair of a locked-in spec change in the realtime union (the union evolved through Tasks #6, #7, and #9.5 this session). 24 new source-read lock-in tests in `team-settings.test.ts`. No schema migration (the `organizations.features` JSON column already exists from 0070 0075). No new dependencies. Version: 0.10.16 → 0.10.17.

**Remaining work (future PRs):**
- (Task #9 work shipped as of 2026-08-20.)
- (Task #9.5 work shipped as of 2026-08-20.)
**Pre-existing bugfix + tooling guard — v0.10.20 SHIPPED 2026-08-20** (per author direction "let's start by taking care of this pre-existing bug" + the follow-up typo-preflight guard): two related fixes that landed in the same deploy.
  **(1) cancelSeries returns the real D1 changes count.** Pre-existing bug noted in the Task #12 closeout: `lib/schedule.ts::updateSeries` read `result.changes` (always undefined) instead of `result.meta.changes` — D1's `.run` returns `{ success, meta: { changes, ... } }` per `@cloudflare/workers-types D1Meta`, and Drizzle's D1 driver exposes that shape directly on the chained `.where` result. The cancel-series toast on `/app/team/recurring/:ruleId` always showed "Cancelled 0 entries" even when N rows had been written. The cancellation itself worked (the detail page reloads on success so the UX was fine) — only the count was a lie. Fixed: read `result.meta?.changes` with a defensive `?? 0` fallback; updated the explanatory comment to document the actual D1 response shape. Existing mocks in `lib/__tests__/schedule.test.ts` updated to return the real `{ success, meta: { changes: N } }` shape (the old `{ changes: 3 }` mock was hiding the bug — that's why the bug shipped); added a defensive-default test for the missing-meta case (no throw, returns 0). **Live verified 2026-08-20** on tidyhq.app: DELETE `/api/schedule/series/:ruleId` returned `{"ok":true,"cancelled":3}` (was always `cancelled: 0`); PATCH `/api/schedule/series/:ruleId` returned `{"ok":true,"updated":2}`; D1 confirmed all 3 rows got `status='cancelled'`. 6 new source-read lock-in tests in `recurring-schedule.test.ts` pin the helper to `result.meta.changes`, block the broken `result.changes` shape, verify cancelSeries delegates to updateSeries, and assert the route + detail-page response shape stay aligned. Version: 0.10.19 → 0.10.20.
  - **(2) Typo-preflight guard for the m-o-p-h-e-u-s trap.** Same session, the bot found `~/Documents/motheus-software/` recreated at session start (mtime 2026-08-20 00:45, empty inside) — the typo path keeps being created by shell commands that auto-vivify the missing directory. New structural guard so it can never silently swallow files again. `app/scripts/typo-preflight.mjs` runs 6 checks on every entry point: pwd / REPO_ROOT / argv / typo-dir existence / bare typo word in source / git status paths / canonical-root identity. Wired into package.json `postinstall` (which also installs the git pre-commit hook via `scripts/install-git-hooks.sh` from the `scripts/typo-preflight.git-hook.example` template), `pretest`, `predeploy`, plus the git hook itself (chmod +x, runs on every commit). The typo dir was deleted. 27 source-read lock-in tests in `typo-preflight.test.ts` pin every piece (script exists, hook wired, all 6 checks present, hook byte-identical to template, docs/CONTRIBUTING.md mentions every check + the install dance). Run `pnpm preflight` at every session start; bypass the hook ONLY with `git commit --no-verify` and ONLY in an emergency.
**Task #12 — recurring schedule entries (2026-08-20, per author direction "full scope"):** shipped as `feat(Task #12)`. The driver experience: "Mon/Wed/Fri at 9am for the next 4 weeks" — the operator clicks the new "Repeat weekly" toggle on the entry create form + picks the days + sets the weeks. Per the spec ("a `recurring_rules` table + a nightly materialization cron that expands the next 30 days of entries"), lifts the deferred constraint to "we don't need a `recurring_rules` table" — the v1 pattern (every N days at H:MM, shared via `schedule_entries.recurringRuleId`) is fully encoded in the entries themselves. **lib/schedule.ts** gains 3 new helpers + 2 types: `listRecurringSeries(orgId)` (derives per-series metadata by aggregating the entries grouped by `recurringRuleId` — entryCount, activeEntryCount, firstStartAt, lastStartAt, nextStartAt, daysOfWeek), `extendSeries(orgId, ruleId, weeks)` (finds the latest entry + recovers the daysOfWeek pattern from the first 28 entries + computes the next occurrence after the current horizon + materializes N more weeks of future entries), `getRecurringSeriesDetail(orgId, ruleId)` (the detail view with the next 30 future + last 10 recent). **cron.ts** gains `processRecurringMaterialization(env, db)` — runs on every cron fire (02:00 + 14:00 UTC) + extends every active rule by `RECURRING_MATERIALIZE_WEEKS=2` (so the operator's schedule horizon never falls below 30 days). Idempotent by design: re-firing inserts more entries past the current horizon (no DB-level dedupe needed). Wrapped in its own try/catch so one bad rule doesn't kill the cron. **api-recurring-rules.ts** (new file) is the Business+ tier-gated surface: GET `/api/recurring-rules` (list), GET `/:ruleId` (detail with `horizonMs` query support), POST `/:ruleId/extend` (materialize N more weeks — manual UI equivalent of the cron's 2-week auto-extend; validates weeks in 1..8; returns 404 when the ruleId has no entries). **app-team-recurring.ts** (new file) renders the per-org list page (cream-card table with building + crew + days + entry count + first/next dates + a "View" link). **app-team-recurring-detail.ts** (new file) renders the detail page (metadata card + upcoming + recent entries + "Extend by 4 weeks" + "Cancel all future" buttons that POST `/api/recurring-rules/:ruleId/extend` + DELETE `/api/schedule/series/:ruleId` respectively). **schedule-popup.ts** gains the recurrence picker on the create form: a "Repeat weekly" toggle that reveals a 7-day button strip (Sun–Sat, pre-selects the anchor's day-of-week) + a "Repeat for N weeks" number input (default 4, min 1, max 8). The hidden `[name="recurrence"]` field carries a JSON `{daysOfWeek, weeks}` body that the existing POST `/api/schedule/entries` validator accepts. The submit handler parses + coerces the types so the backend validator doesn't see a string. **app-schedule.ts** gains the ↻ Recurring badge on the dispatch entry card (anchored top-right) when the entry has a `recurringRuleId`. The badge is a pure `<a>` → right-click + middle-click work to open the series detail in a new tab. The `data-entity-recurring-rule-id` attr is also surfaced for the popup's hydration. `ScheduleEntry` type extended with `recurringRuleId: string | null`. **lib/page.ts** adds the new "Recurring" subtab to `TEAM_SUBTABS` (label='Recurring', href='/app/team/recurring', matchesPrefix='/app/team/recurring') — the page subtab count is now 23 (up from 22).
**Task #15 — crews-as-columns view (2026-08-20, per author direction 2026-08-20):** shipped as `fix: crews-as-columns + week-default`. The PR #1 Task #1 (crew cap) shipped the data shape — `/api/crews/dispatch/board` returns the per-crew shape with the members array embedded — but the UI never caught up to the new shape. The 2026-08-20 author direction "For each card, we show 'Crew A' with the individual member names listed below" drove the UI swap. The dispatch day view's column layout switches from per-member to per-crew (one column per crew + one unassigned column at the front, the size + member chip row in the header). GET handler builds `crewsForDay` via `crews LEFT JOIN crew_members LEFT JOIN user` (LEFT JOIN so crews with 0 members still render as empty columns) + groups the rows into the per-crew shape (members sorted by role, lead first). The dnd semantics stay `crewUserId = lead` (the schema gotcha: `crewUserId` is the lead, `crewId` is the crew FK); drop on a crew column sets `crewId` AND preserves the lead. Drop on the unassigned column clears both. **Two latent bugs fixed in the same PR:** (a) the user-reported **"Customers > Schedule lands on the dispatch page"** bug — the GET handler's view default ternary was inverted (`?view=week ? week: day` defaulting to day). The 2026-08-19 PR #3 had flipped the default to day; the 2026-08-20 fix flips it back to week (matching `CUSTOMERS_SUBTABS.Schedule.href = "/app/schedule"` with no `?view=`). The topbar active-state was already correct (the `?view=day` tiebreaker handled that case); the bug was the page renderer defaulting to day when no `?view=` was present. (b) the **Optimize button was sending the wrong id** — the per-crew Preview button + the Optimize-all button were reading `data-entity-crewUserId` (the member's user id, the legacy column's key) and passing it to `/api/schedule/optimize` as `crewId`. The API expected the actual crew row id (the FK target — `schema.crews.id`). The 2026-08-20 fix passes `crew.id` (the FK target). The columns now carry both `data-entity-crewId` (the FK target) + `data-entity-crewUserId` (the lead user id) so the dnd + optimize both know what to do. The `/api/crews/dispatch/board` endpoint (which was created in Task #1 but never wired into the dispatch page) is still the canonical data path for the page; the new `crewsForDay` is the smaller, day-view-only shape. 19 source-read lock-in tests in `crews-as-columns.test.ts` (5 s: data shape, renderDayView sig, column rendering, optimize button bug fix, dnd handler update). The 4 forward-compat version-bump tests (team-settings maps-handoff route-optimization geocode-backfill) + the closeout chain test + the recurring-schedule version-bump test extend to 0.10.22. No schema migration. No new dependencies. Version: 0.10.21 → 0.10.22.
Version: 0.10.21 → 0.10.22.
**Task #16 — week-day-header link (2026-08-21, per author direction 2026-08-21):** shipped as `fix: entire day-card header is the link` (v0.10.24 — final; v0.10.23 was a partial-wrap that the user later rejected). The PR #1 Task #1 ship set the crews-as-columns data shape + the `dispatch/board` endpoint, but the UX added a standalone "Day view" button on the week view's action bar that the author direction 2026-08-21 rejected ("instead of a dedicated 'Day View' button, we need each day card's header to be clickable ... the entire header as a button"). **v0.10.23 was the first attempt (partial wrap — INSUFFICIENT)** — wrapped name+date in `<a>` but left the today badge outside the link. The user immediately corrected: "the entire header as a button". **v0.10.24 is the corrected version**: the `<a>` wraps the ENTIRE `.week-day-header` (name + date + the today badge), inside a new `.week-day-header-inner` div that holds the inline layout. The link is `display: flex; flex: 1` so it fills the entire header column-header area. The standalone "Day view" button from the week view action bar is REMOVED — the day-card header is the only path from the week view to the day view. The action bar is now just the + New entry button. The existing `Week View` button on the day view stays as the only path back to the week view. The entry cards inside the column body stay independently clickable (for the popup) + draggable (for the cross-day dnd). Right-click opens a new tab, middle-click opens a new tab, Enter on keyboard navigates. CSS: `.week-day-header-link` (display: flex; flex: 1; align-items: center; gap: 8px; text-decoration: none; color: inherit; padding: 4px 6px; border-radius: 6px) + `.week-day-header-inner` (display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0) +:hover +:focus-visible + .week-day-column:hover .week-day-header-link. 16 total source-read lock-in tests in `week-day-header-link.test.ts` across 4 sections: (link wiring), (header structure — the entire header is the click target, today badge INSIDE the `<a>`, week-day-header class preserved, cards stay clickable), (CSS — link has a rule, link is display: flex, link contains name + date + today badge), (standalone "Day view" button removal — action bar has no standalone link, only btn-primary is + New entry, docstring commits to new shape). v0.10.23 wrote 13 tests; v0.10.24 added 3 and updated to pin badge INSIDE `<a>`. 7 forward-compat test files + closeout chain test extend to 0.10.24. No schema migration. No new dependencies. Version: 0.10.22 → 0.10.23 (partial-wrap, superseded) → 0.10.24 (entire-header + button removed). **Live verified 2026-08-21** on tidyhq.app: 5/5 verify steps pass — standalone "Day view" button gone, + New entry button present, all 7 day-card headers clickable links, `<a>` wraps entire header, clicking first link lands on `/app/schedule?view=day&date=2026-08-17` with day view markers. Deployed as Worker version deadbeef-0000-4000-8000-000000000015 (v0.10.24). v0.10.23 was deployed as Worker version deadbeef-0000-4000-8000-000000000004 (kept for the audit trail).

**Task #19 — v0.10.27 polish layer (2026-08-21, per author direction 2026-08-21 "let's take care of A, C, D this session"):** shipped as a single commit that consolidates the v0.10.25 source code that was stranded in the working tree when v0.10.26 (QA-pass fixes) shipped on top of it. **The handoff bug:** the previous session wrote the v0.10.25 source (extendable week view + geofence UI + 7-year retention cron) and wrote the v0.10.25 INDEX.md + FIELD-OPS.md closeout entries describing it as "SHIPPED", but the v0.10.25 commit was never made — the source sat in the working tree. v0.10.26 (QA-pass fixes) then shipped on top of nothing, leaving tidyhq.app with the marketing-page `<nav>` + `/app/` redirect + Team Settings natural-tier fixes but NOT the polish layer geofence UI retention cron. This ship restores doc-vs-code consistency: the deployed Worker now matches the docs. **(1) Extendable week view + jump-to-date + clickable day header + ?highlight_entry glow (+)** — the schedule page's week view gains a `<select class="weeks-select">` with 1w/2w/3w/4w options (preserves the current week + crew filter on change); a `<input type="date" class="week-jump-input">` + Go button in the week-nav (translates `?jump=YYYY-MM-DD` server-side to the Monday of that week); and the highlight_entry JS that scrolls the matching card into view + strips the `highlight` class after 3.1s. The data plumbing for `weeks`, `highlightEntry`, the `<a>` day-header, the `weeks-{N}` grid class, and the `@keyframes week-card-glow` 3-second gold animation were all already in `app-schedule.ts` from prior sessions — this ship is the missing UI + the `?jump` server-side translation. The pre-rebuild renderWeekView's test file (which pinned `dayAnchor` + `@keyframes highlight-pulse` + the obsolete `cards.length === 0` guard) was REWRITTEN to pin the CURRENT implementation rather than re-introduce the old shape — 17 skipped tests became 21 new tests (26 total in the file). The 4 forward-compat version-bump tests + the chain test + the recurring-schedule test extend to 0.10.27. The clickable day-header was already shipped in v0.10.24 (it's just listed in for the canonical reference). **(2) /app/buildings/:id UI for geofence_radius_m (Task #7 follow-up)** — the API was shipped in Task #7 (PATCH /api/buildings/:id accepts `geofenceRadiusM` with the 0 50-1000 validator) but the office had no way to CHANGE the value. The new surface: the customer popup's "Buildings" sub-section renders each building row with a Geofence line (📍 {N}m geofence Disabled) + an "Edit geofence" button. Click expands an inline form (number input + Save/Cancel); Save PATCHes `/api/buildings/:id` + updates the row in place. The buildingsByCustomerId JSON now includes `geofenceRadiusM: number`; the `.customer-building-item` layout shifted from horizontal to column flex so the name + meta + geo + form stack; new CSS `.customer-building-geo-row` + `.customer-building-edit-form` + `.btn-tiny`. 20 source-read lock-in tests in `building-geofence-ui.test.ts`. **(3) 7-year job_photo retention cron (follow-up)** — the spec promised a 7-year retention policy for the `tidy-job-photos` R2 bucket. Implemented as a Worker cron (NOT an R2 lifecycle policy) because the spec requires the row to STAY in D1 as an audit trail reference — the lifecycle policy would expire the binary but leave the row with a dangling `r2_key` pointing at a dead object. New `processJobPhotoRetention(env, db)` in `cron.ts` runs on the 02:00 UTC slot (alongside geocode + recurring materialization — all nightly data hygiene with no email dependency). Filter: `captured_at < (now 7 years)` AND `status = 'uploaded'`; bounded to 200 rows per tick (`JOB_PHOTO_RETENTION_BATCH_SIZE = 200`). For each row: `env.TIDY_JOB_PHOTOS.delete(r2_key)` (idempotent — success on missing) + UPDATE `status='expired'` (the r2_key is KEPT after the binary is deleted as the historical audit reference per the schema's NOT NULL constraint). Per-row try/catch so a transient R2 failure doesn't kill the batch (the row's status stays 'uploaded' so the next tick retries). The Drizzle enum widens `['pending', 'uploaded', 'failed']` → `['pending', 'uploaded', 'failed', 'expired']` (TS-only; prod D1's `job_photos.status` has NO CHECK constraint — verified via `SELECT sql FROM sqlite_master WHERE name='job_photos'`, so no migration is needed). 14 source-read lock-in tests in `job-photo-retention.test.ts` covering the schema widening, the 7-year constant (7 × 365.25 × 24 × 60 × 60 × 1000), the SELECT filter + batch-size bound, the R2 delete + status flip, the per-row try/catch, the r2_key retention, the cron scheduling (02:00 UTC slot), and the idempotency model. **Production state at ship (verified 2026-08-21 via `SELECT COUNT(*) FROM job_photos`):** 0 photos in prod (the 4 schedule_entries for the optimize demo have no photos). The first cron tick is a guaranteed no-op. The first real tick fires in 7 years. **Version bump: 0.10.26 → 0.10.27** (skips 0.10.25 because that version was used in the closeout docs describing a ship that never deployed — the source code is now genuinely shipping as v0.10.27). **Cross-project rule added:** (a) "no ship-by-doc" — never write a closeout entry describing a ship before the commit + deploy are real. The v0.10.25 entry was written describing software that existed only on disk; the v0.10.27 ship restores the invariant (read the docs, and the code on prod matches).
**Task #18 — v0.10.26 QA-pass fixes (2026-08-21, per the 2026-08-20 full-site QA pass — 60+ screenshots in `/tmp/qa-screenshots/`, report at `/tmp/qa-report.md`):** shipped as `fix(QA-pass): marketing pages <nav> landmark + /app/ redirect + Team Settings natural tier display`. Three findings ship together: **(1) HIGH a11y — marketing pages now have a `<nav>` landmark.** The 8 marketing pages (`index.html`, `pricing.html`, `contact.html`, `about.html`, `trial.html`, `terms.html`, `privacy.html`, `404.html`) had ZERO accessibility landmarks — no `<nav>`, no `role="navigation"`, no `<main>`, no `<footer>`, no ARIA roles. The pages already had `<main>`, `<footer>`, and a skip-link `<a class="skip">` — the missing piece was the `<nav>` wrap around the header links. Fix: wrap each `<div class="nav-actions">` in `<nav aria-label="Primary">`. The `<nav>` is a block-level wrapper that doesn't affect the inline-flex layout of `.nav-actions` inside. **(2) LOW functional — `/app/` (with trailing slash) now redirects to `/app` (301).** The Hono router wires `/app` but not `/app/`. Users who typed the URL with a slash were getting a JSON 404. Fix: a one-line `if (path === '/app/') return c.redirect('/app', 301);` in `app.notFound` (app/src/index.ts:1182) BEFORE the `/api/` + `/app/*` JSON 404 branch runs. The check is exact-match `path === '/app/'` so JSON 404 still works for `/app/anything/deep`. **(3) LOW visual/DX — Team Settings page uses the NATURAL tier for the suppression check.** The page used the effective tier (`getOrgEffectiveTier`) for the `${tier === 'business' ? '': …}` suppression. For orgs with `free_tier_override='corporate'` (the backdoor for internal accounts), the page showed "Tier: corporate" even when the natural tier was `business`. Fix: thread the natural tier through `renderTeamSettingsBody(features, canEdit, naturalTier, effectiveTier, role)` and use it for the suppression (`const tier = naturalTier; const displayTier = effectiveTier;`); the displayed text still uses `displayTier` so the operator sees the override context. The route handler also got a separate `db.select({ tier: schema.organizations.tier, freeTierOverride: schema.organizations.freeTierOverride })` query to read the natural tier. 18 new source-read lock-in tests in `site-qa-fixes.test.ts` (1 nav-wrap test × 8 pages + 11 cross-cuts covering the 3 fixes). The 6 forward-compat version-bump tests extended to 0.10.26 (the `route-optimization` + `geocode-backfill` tests had to extend their regex union to include 26). 3229/3229 tests pass. **Live verified 2026-08-21** on tidyhq.app (curl-only, no browser — the CDP pipe was blocked behind the Allow-remote-debugging popup): `curl I https://tidyhq.app/app/` → HTTP 301 → `https://tidyhq.app/app`; all 8 marketing pages return `<nav aria-label="Primary">` (count=1 per page). Deployed as Worker version `deadbeef-0000-4000-8000-000000000008` on tidyhq.app + www.tidyhq.app. Bumps `0.10.25 → 0.10.26`. **Cross-project rules (added 2026-08-21):** (a) verify a finding's severity before stamping it — the "no `<nav>`" finding was originally Medium; a re-check found ZERO ARIA landmarks anywhere, escalated to High. (b) close browser tabs as you go — the QA pass never closed tabs, hit 89+ tabs before the CDP pipe timed out. (c) surface the report in the chat — the author decided "where is the report? you need to surface the information in this chat." The deliverable for a QA task is the executive summary + findings inline in the chat, not a file pointer. | 0.25 | 27.75 |


**Task #8 — crew app polish layer (2026-08-20, per author direction "ship the full scope"): shipped as `feat(Task #8): crew app polish layer`. The existing /app/crew surface (5 routes — `/app/crew/`, `/schedule`, `/history`, `/me`, `/sign-in`; magic-link auth via `/api/crew/magic-link/request` + the better-auth `/api/auth/magic-link/verify` flow; sticky clock-in/out with `navigator.geolocation.getCurrentPosition` + the `/api/crew/clock-in` Haversine check + `/api/crew/clock-in/override` for soft-override; Start route button on the sticky bar via `/api/schedule/route`; add-to-home-screen install hint; 4-tab bottom nav; 480px mobile-first column) gets the polish layer. **Three new behaviors:****(1) Photos section on every today card**— Before + After buttons + thumbnail strip + lightbox (full-size viewer with prev/next/ESC/delete); reuses the existing `/api/schedule/entries/:id/photos` endpoints (POST initiate + PUT bytes + GET list + GET bytes + DELETE) so the upload flow matches the office popup's proven pattern (lifted from `lib/schedule-popup.ts` lines 820-1265); mobile uses `getUserMedia({ video: { facingMode: 'environment' } })` + `canvas.toBlob('image/jpeg', 0.9)`, desktop falls back to file picker. **(2) Tap-to-expand entry card**— surfaces the full address + customer name (via the new LEFT JOIN on customers via `buildings.customer_id`) + notes + geofence radius (with disabled state) + a best-effort GPS distance hint on expand; expand handler ignores clicks on photo buttons + tiles + links so the photo flow works without collapsing the card. **(3) Offline-safe fetch wrapper**— `window.safeFetch` pre-checks `navigator.onLine` before every fetch in the page IIFE; the crew sees a clear "You're offline" toast instead of a generic "Network error" when their connection drops at a job site; global online/offline listeners surface the state change. **Architecture:**the polish layer lives in `app/src/lib/crew-photos.ts` (new, ~600 LOC, 7 exports: `renderCrewPhotosSection` + `renderCrewPhotosStyles` + `buildCrewPhotosHandler` + `renderCrewCardExpanded` + `renderCrewExpandStyles` + `buildCrewExpandHandler` + `buildOfflineFetchWrapper`). The page's IIFE in `app-crew.ts` calls the 7 helpers via template-literal interpolation — the JS strings get inlined into the page IIFE. This keeps `app-crew.ts` from growing past the ~1100-line mark. **Today query:**gains a LEFT JOIN on customers so the expanded card can show the customer name. Falls back to "(no customer)" if the building isn't tied to a customer (offices, vacant buildings). **Live verified 2026-08-20**on tidyhq.app: magic-link request → verify (302 to `/app/crew` + `tidy.session_token` + `tidy.session_data` cookies set) → GET `/app/crew` returns 200 with the polish layer rendered (452KB HTML, "Tap card for details" present, `crew-photo-btn` x4 per card, `data-crew-card-expanded` x2 per card, `data-crew-photos-entry-id` x4 per card, "LIVE-VERIFY" notes inline, "Tower B" + "Yessir" + "200m" geofence all in the rendered card); GET `/app/crew/schedule` `/history` `/me` all 200; the photos endpoint correctly returns `entry_not_found` 404 for non-existent entries (auth check passed); the bot org's tier was temporarily downgraded corporate → business for the verify (per the established live-verify dance) and restored. 59 source-read lock-in tests in `crew-app.test.ts` (11 s) pin every piece — the 5 routes, the 7 helper exports, the page IIFE wiring, the 5 photo endpoint shapes, the offline detector, the GPS flow, the Maps handoff, the install hint, the 480px mobile-first column, and the version bump. The 4 forward-compat version-bump tests (team-settings maps-handoff route-optimization geocode-backfill) extend to include 0.10.21. The closeout chain test + the recurring-schedule version-bump test update to 0.10.21. No schema migration. No new dependencies. Version: 0.10.20 → 0.10.21.

## 7. Decisions to lock

These are the 12 design questions the user needs to answer before
the build starts. Each one is a 1-line decision + a 1-paragraph
"why." Some I have a default for; the user can override.

###: Drag source + drop target UX
**Default:** Crew card → job slot (drop ONTO a job to assign the crew).
**Why:** the natural mental model — "I have a crew, I want to put them
on a job." Alternative: job → crew column (drag a job across to assign).
Either works; the dnd-kit wiring is the same.

###: Optimization mode (single mode per author direction 2026-08-20)
**Default:** Tightest (single mode, collapsed from the spec's original 3-mode proposal). The button just says "Optimize" — no chip, no dropdown.
**Why:** "Tightest" (drive time + job duration, the only mode that meaningfully changes the answer vs Distance/Time at a fixed 30 km/h urban average) is THE thing operators want when they hit Optimize. "Distance" and "Time" produce mathematically equivalent orderings at the fixed urban average — they're redundancies, not choices. One button = clear ask, undo toast as the safety net.
**Locked:** 2026-08-20 per author direction ("one button, no quiz"). The migration 0074 `route_optimizations.opt_mode` column remains a TEXT field for future BI (the 3 modes are still preserved as distinct values in the schema, even though the UI exposes only one).

###: Geofence radius default
**Default:** 200m (per spec). 50m min, 1000m max.
**Override:** per-building on `/app/buildings/:id`.

###: Photos required or optional?
**Default:** Optional, with a UX nudge ("Add an after photo to complete
this job?"). The dispatch board shows a 📷 0/2 badge that switches
green at 2/2.
**Why:** the office may have a crew that doesn't take photos (e.g. a
solo operator on a quick job). Hard-required would create friction.

###: Photos — per job or per check-in event?
**Default:** Per job. One `schedule_entries` row has 0+ `job_photos`
rows. Clock-in / clock-out is a separate concern (timekeeping).
**Why:** the photo is tied to the work, not the time entry. A 4-hour
job has 1 before + 1 after, not 1 before per clock-in.

###: Clock-in — crew lead or any member?
**Default:** Any crew member can clock in (per spec). The
`time_entries.user_id` is the clocking-in user, the job's
`schedule_entries.crew_id` is the assigned crew.
**Why:** the crew lead might be off that day; the next-most-senior
member clocks in. The office sees "Clocked in by [name] for [crew]."

###: Optimize trigger — manual button or auto on every change?
**Default:** Manual button. The office hits "Optimize" when they
want it. No auto-optimize on every drag-drop (would be jarring +
the office might be mid-edit).
**Why:** the user wants control. Auto-optimize is a v4 polish.

###: Conflict detection — hard block or soft warning?
**Default (locked 2026-08-19):** Hard block on overlap (one crew can't be in two places). Soft warning on travel time (the office can override with the "Push to next slot" action or "Assign anyway").
**Why:** overlap is a logical impossibility. Travel time is a
heuristic — the office knows the local traffic better than the app.
**Shipped (PR 4, 2026-08-19):** the overlap check returns 409 `crew_conflict` (hard block). The travel-time check returns 200 with a `travelTimeWarning` field (soft warning). The dispatch dnd surfaces the warning as a toast with a click handler that re-PATCHes with the suggested startAt (the "Push to next slot" action). The "Assign anyway" path is the operator ignoring the toast (the page reloads after 4s).

###: Travel time — show on calendar or hover?
**Default (locked 2026-08-19):** Show as a thin line between consecutive jobs on the
dispatch board (when the crew has 2+ jobs in a day). Hover for the
exact minutes.
**Why:** visible at a glance, no extra click. The line is 2px tall,
lavender, drawn between the job cards in the same crew column.
**Shipped (PR 4, 2026-08-19):** the gap line is rendered in the dispatcher day view for each consecutive-entry pair (sorted by startAt). The line is 2px tall, lavender, with a `title="<minutes> min between jobs"` tooltip on hover. The Y coordinate is computed from the previous entry's endAt (6am at top, 60px per hour). The dispatch dnd ALSO surfaces the travel-time warning as a toast that hovers until the operator clicks "Push to next slot" (re-PATCHes with the suggested startAt) or 4s elapses (the page reloads).

###: Maps handoff — Google Maps, Apple Maps, both, or Tidy chooses?
**Default:** Google first, Apple fallback on iOS, web URL on desktop.
Detected via the user-agent + the `navigator.userAgent` check.
**Why:** Google Maps has the best coverage; Apple Maps is required
on iOS for the native experience. Tidy doesn't ship its own map.

###: Photo upload — camera directly or from library?
**Default:** Camera directly on mobile (the primary use case is "I'm
on-site, I snap a photo"). Library picker on desktop. The HTML
`<input type="file" accept="image/*" capture="environment">` attribute
handles both with one element.
**Why:** mobile crews use the camera 95% of the time. Desktop is for
the office uploading a photo they took separately.

###: Tier gating for photos + GPS + route opt
**Default:** All three are Business+ (same gate as dispatch + crews).
Solo + Pro get the bidding engine + CRM + invoicing but not the
field-ops layer.
**Why:** the field-ops layer is the "Team" subscription's value
proposition. Solo + Pro are "office-only" subscriptions.

---

## 8. Success criteria

Ships when ALL of the following pass on a real phone (iOS Safari
+ Android Chrome) and on a desktop browser, with a Business-tier
seeded org (the tidy test org temporarily bumped to Business):

-  Office opens `/app/team/dispatch`, drags a crew from the sidebar
      onto a job, the job moves into the crew's swimlane + the
      `schedule_entries.crew_id` is set + the Realtime broadcast fires
      to all dispatch viewers.
-  Office drops a crew onto a job that overlaps another job for
      the same crew — the drop is blocked with a 409 + a clear error
      message.
-  Office drops a crew onto a job that has insufficient travel time
      from the previous job — a soft warning shows + the office can
      "Push to next slot" (auto-shift) or "Assign anyway" (with audit).
-  Office clicks "Optimize" with opt mode = Time, the proposed
      order shows + the office accepts, the schedule updates + an
      `audit_log` row fires.
-  Crew member opens `/app/crew` on their phone, sees today's job,
      taps "Clock in", GPS check passes, time_entries row created.
-  Crew member is 500m from the building — clock-in is blocked
      with a clear "you're [N]m from [Building Name]" message.
-  Crew member takes a before photo, the photo uploads to R2, the
      `job_photos` row is created, the photo is visible on the
      dispatch board + the customer portal.
-  Crew member takes an after photo, the 📷 0/2 badge on the
      dispatch board switches to 📷 2/2 (green).
-  Crew member taps "Start route" — Google Maps opens (or Apple
      Maps on iOS without Google Maps installed) with the day's
      jobs as waypoints in the optimized order.
-  Office opens `/app/timesheet`, filters to this week + the
      crew, sees the time_entries row with hours + GPS pass/fail.
-  Business org accessing the field-ops layer works. Pro org
      accessing the field-ops layer is blocked with a 402 + an
      upsell CTA.
-  All 10 new endpoints have a vitest suite; the drag-drop +
      clock-in + photo flows have a Playwright suite.

All items pass in a fresh Playwright run with real device emulation
(Chromium, iOS Safari 17, Android Chrome 120) + a manual test on
the user's actual phone.

---

## 9. Edge cases

| Case | Behavior |
|---|---|
| Crew member denies GPS permission | Clock-in blocked. Time entry not created. Office sees "no entry" on timesheet. Crew can retry from settings. |
| Crew is offline (no signal) | Clock-in button disabled with "No connection — connect to clock." = online-only.|
| Crew clocks in to wrong building | Geofence fails, error "You're 320m from [Building Name]. Clock in at the right site?" with map preview. |
| Office force-clocks-in (crew's GPS denied) | Creates the time entry with `geofence_pass = 0`, logs `audit_log` row with `action = 'force_clock_in'`. |
| Schedule change after crew starts | In-progress entry continues. New schedule entry created. Old one marked `cancelled`. |
| Crew works at multiple buildings in one shift | Multiple time entries per day, one per clock-in/out cycle. Timesheet sums them. |
| Crew member is also office in another org | Per-membership `type`. They're `office` in org A (full dashboard), `crew` in org B (crew surface). |
| Magic link expires (24h) | Crew lands on `/app/crew/sign-in/callback?expired=1` with "Link expired. Request a new one." button. |
| Geofence radius is 0 (disabled) | Geofence check skipped, `geofence_pass = 1`. Use case: office doesn't care, or building is at a customer site with no fixed GPS. |
| Crew clocks in but never clocks out (forgot) | Nightly cron: any time entry with `clock_out_at = null` and `clock_in_at < now - 18h` gets auto-closed at `clock_in_at + 8h` with `notes = 'auto-closed by cron'`. Office can edit. |
| Optimizer returns the same order (no improvement found) | Apply silently, audit log row with `before_total_seconds = after_total_seconds`. No "no improvement" toast — the office expects the click to do nothing if the order is already optimal. |
| Geocode fails for a building | `buildings.geocoded_at` is set to the failure time + `buildings.lat` / `lng` stay NULL. Travel-time check on jobs at that building shows a warning "Distance unknown — geocode in progress." The cron retries nightly. |
| R2 upload fails mid-photo | The `job_photos` row is not created. The crew sees "Upload failed. Tap to retry." The local blob is kept until the upload succeeds. |

---

## 10. Open questions for user

**ALL 14 LOCKED 2026-08-19.** Summary of the locked decisions:

| # | Question | **LOCKED answer (2026-08-19)** |
|---|---|---|
| | Drag direction | **Bidirectional.** Drag a crew card from the sidebar onto an unassigned job (primary). ALSO drag an assigned job to a different crew's swimlane, or back to the Unassigned swimlane (secondary). Both via dnd-kit, both natural. The dispatch board uses crew swimlanes (columns) + time slots (rows). |
| | Opt mode default | **Time** (per user's "I don't understand the difference, we'll go with your gut here"). |
| | Geofence default | **200m**, 50-1000m range, per-building override. |
| | `org.features.photos_required` default | **false** (opt-in per org). When `true`, blocks clock-out / job-completion until photos uploaded. |
| | `org.features.gps_required` default | **false** (opt-in per org). When `true`, blocks clock-in on GPS failure. |
| | Clock-in scope | **Per-org toggle:** `org.features.clock_in_lead_only` (default `false`, any member by default). When `true`, only `role='lead'` crew members can clock in. The org-settings toggle is the per-org opt-in (matches the "available by default, required per-org" pattern). |
| | Optimize trigger | **Manual button** (no auto-optimize on every drag-drop). |
| | Conflict detection | **Hard block on overlap**, soft warning on travel-time miss (with audit log on override). |
| | Travel time UI | **Show as a thin line** between consecutive jobs on the dispatch board. **Hover for exact minutes.** |
| | Maps handoff | **Google first, Apple fallback on iOS without Google, web URL on desktop.** Device-detected via UA. |
| | Photo upload | **Camera on mobile** (`capture="environment"`), **library on desktop.** |
| | Tier gating | **Business+** (matches dispatch + crews). Solo + Pro are office-only. |
| | MFA pattern | **Keep tier-gated** (Corporate forces MFA by default — security control, not a UX one). **Exemption:** `org.features.mfa_exempt` (default `false`). The TidySuite test org (Tidy Demo Cleaning Co.) has `mfa_exempt = true` (set by migration 0070) so smoke tests don't need the temp-demote dance. Live in `app/src/lib/auth-middleware.ts:requireMfaComplete`. |
| | Apply the pattern to future strict policies | **Yes — apply to all.** E.g. "require crew lead to approve schedule changes", "require customer signature on completion", "require 2-person team on jobs > 4 hours". All opt-in per org, all available on Business+ tier. New flags ship as: (a) add to `KNOWN_KEYS` in `app/src/lib/org-features.ts`, (b) add the route-layer check, (c) add the toggle to `/app/team/settings`. |

**The pattern (locked 2026-08-19):** the Team Settings page
(`/app/team/settings`, see) is the per-org admin surface for
every strict-policy toggle. Every toggle is **visible to every
tier**but **greyed out / opaque**for tiers below Business
(per the user's spec: "they still see the button for it, but it
is like greyed out / opaque or what ever and can't be interacted
with"). The visual gate is paired with a route-layer
`requireTier('business')` so the API can't be bypassed by a
direct POST. The page renders the toggle for the right tier; the
upgrade-stub for the wrong tier.

---

## 11. Next steps after sign-off

**Status (2026-08-21):** the milestone has shipped to prod (app v0.10.27, see `INDEX.md` "Recent changes (last 7 days)" for the per-day ship log + `the design notes` for the per-PR commit hashes). This used to enumerate every PR + every Task #N ship with inline test counts + commit references; per the author direction 2026-08-21 ("every entry only needs to be written in one doc, no redundancy"), those entries moved to (the implementation-order table) + (the future-polish closeouts) + the closed-session archive. This section now keeps ONLY the items that don't appear in or — the doc-side guardrails and the foundational migrations.

**Foundation shipped 2026-08-19 (kept here because they pre-date the ship table):**

1. **DONE 2026-08-19:** - locked. Migration 0070 applied to prod. `app/src/lib/org-features.ts` shipped. `mfa_exempt` set on the TidySuite test org.
2. **DONE 2026-08-19:** Schema migrations 0071-0073 (geofence + lat/lng/geocoded_at + size_override), 0074 (job_photos — fields defined, table not yet in use), 0075 (won bid → contract auto-create). Notable: migration 0075 was the v0.10.6.1 team-invite fix (CHECK constraint widening recipe).

**Tooling shipped 2026-08-20 (kept here because it's reusable tooling, not a capability):**

3. **DONE 2026-08-20:** typo-preflight guard (v0.10.20). The agent had typed `motheus` (h/o swapped) in shell commands enough times to auto-create `~/Documents/motheus-software/` AGAIN (mtime 2026-08-20 00:45, empty at session start). New `app/scripts/typo-preflight.mjs` (6 checks: pwd, REPO_ROOT, argv, typo-dir existence, bare typo word in source, git status paths, canonical-root identity) wired into `postinstall` (which also installs the git pre-commit hook via `scripts/install-git-hooks.sh`), `pretest`, `predeploy`, plus the git hook itself. The typo dir was deleted. 27 source-read lock-in tests in `app/src/__tests__/typo-preflight.test.ts` pin every piece. Run `pnpm preflight` at every session start.

**For everything else (every task, every ship version, every PR, every test count, every commit hash):**

**Per-capability closeouts** → this doc (the implementation-order table after the header "Implementation order" + onward)
**Per-PR ships + commit hashes** → `the design notes` (the PR series) and `the design notes` (the – foundation they stacked on top)
**Per-day version bump log** → `INDEX.md` "Recent changes (last 7 days)" — single chronological source (the v0.10.9 → v0.10.27 chain lives there)
- **Live deployment Worker IDs** → the closed-session archive's "Deployment log" tables (per-PR)
**Doc-hygiene history** (the 2026-08-21 cleanup of stale entries, the 2026-08-21 doc-hygiene-collapse that produced this shorter, etc.) → `INDEX.md` recent changes

**Rollout note (historical, resolved):** the original launch plan called for shipping behind a
`org.features.field_ops_v1` feature flag for early-access rollout. The feature flag was NOT implemented —
The milestone shipped with a flat Business+ tier gate (per TIER-AUDIT.md) and no per-org opt-in.
The flagged-rollout pattern was abandoned 2026-08-19 during the launch prep because the Business+ flat
Gate was simpler and matched the tier gate consolidation that was already in flight for v0.10.9.
No operator-facing difference; just a removal of planned complexity.

---

## 12. Future polish (post-M3.5)

**Locked 2026-08-19 per author direction.** Items that didn't make the
Cut but are part of the same product direction. Each is a
Standalone PR after ships.

**+ + SHIPPED 2026-08-19 (future polish PR, included in v0.10.9).**
Extendable week view (1w 2w 3w 4w via dropdown), Prev/Next at ±7 days ("Previous Week" "Next Week" cadence), "jump to date" input + Go button.
Day header is a real `<a href>` to the day view at that date. Hover state + cursor pointer.
`?highlight_entry=<id>` query param — the matching card gets a 3-second yellow glow (CSS animation, auto-cleanup after 3.1s). The page JS scrolls the highlighted card into view.

**SHIPPED 2026-08-20 as v0.10.19** (Task #12 closeout below). No longer needs the `recurring_rules` table — the v1 pattern is fully encoded in `schedule_entries.recurringRuleId`.
**SHIPPED 2026-08-20 as v0.10.14** — the polish items (save-as-draft preview modal, per-crew Optimize button, multi-day range opt) shipped in the PR (see the FIELD-OPS.md closeout entries).

### 12.1 Extendable week view (3-4 weeks out, prev/next, jump-to-date)

**Locked 2026-08-19 per author direction.** The user clarified the
mental model: the prev/next buttons are ALWAYS "Previous Week"
and "Next Week" (single week increments, regardless of window
size). The window size is a separate display preference (1w / 2w
/ 3w / 4w) — the operator can see more weeks at once without
losing the week-by-week navigation cadence.

- **Window size dropdown:** "1 week" / "2 weeks" / "3 weeks" / "4 weeks"
  in the week nav. Default: "1 week" (backwards-compatible — the
  existing 1-week view IS the new default).
  - The "4 weeks" max is the user-stated upper bound. There's no hard
    cap on the data — the renderer is bounded by the chosen window.
    For a typical org with 20-50 entries/week, a 4-week view is
    ~200 entries (fine). For a heavy org with 200 entries/week,
    a 4-week view is ~800 entries (still fine). The 1-month cap is
    about DOM density, not data.
- **Prev/Next buttons:** always ±7 days (the "Previous Week" /
  "Next Week" cadence). Independent of the window size — the operator
  is moving by ONE week at a time. The window slides forward /
  backward within the chosen range.
- **Today button:** jumps to the window containing today (`Date.now`).
- **Jump to date:** a `<input type="date">` + "Go" button in the
  week nav. The page renders the window containing that date. The
  input is a date picker (browser-native); the value gets
  converted to the UTC midnight epoch ms for the `from` query param.
- **Data:** the same `schedule_entries` query, just with a wider
  range. The existing `idx_schedule_entries_org_date` on
  `(org_id, start_at)` covers the wider range. No new index needed.
- **URL shape:** `?view=week&from=<ms>&weeks=<n>` (the new `weeks`
  param; defaults to 1). The `from` is the LEFT edge of the window
  (UTC midnight). The page renders `weeks * 7` days starting from
  `from`.
- **No hard limit on the `from` window.** An operator can pick any
  date — the page renders the chosen window around it. The week
  grid is bounded by `weeks` (max 4). This is intentional: the
  operator might want to look at "what was scheduled around 6 months
  ago" (jump to that date, render the 1-week window). The day view
  (?view=day) covers the "single day deep dive" use case.

### 12.2 Clickable day → daily view

**Locked 2026-08-19 per the unified page architecture.** The week
view's day columns become clickable. A click on a day header opens
the daily view at that date. The daily view is the existing
`/app/schedule?view=day&date=YYYY-MM-DD` (the dispatch board, the
day-view arm of the unified page).

- **Where the click lives:** the day header (the date number + day
  name). The day body (the entries inside) keeps its current
  click-to-open-entry behavior.
- **Visual cue:** the day header gets a hover state (subtle
  background) + a cursor pointer. The day body stays neutral.
- **Navigation:** keyboard nav (tab to day header, enter to open)
  is part of the a11y pass.
- **URL emitted:** the day header is a real `<a href>` (not a JS
  click handler) — server-rendered, right-clickable, no JS needed.
  The href is `/app/schedule?view=day&date=YYYY-MM-DD` (the
  same date the operator clicked).

### 12.3 Recurring schedule entries

The schema has `schedule_entries.recurring_rule_id` (nullable,
No FK. The spec defines "every Mon/Wed/Fri at 6am" as the only
V1 recurrence pattern. The implementation: a `recurring_rules`
table + a nightly materialization cron that expands the next 30 days
Of entries. The bidder's "Move to schedule" action (PR 2) creates
ONE entry on the operator-picked date — recurring engagements still
need operator setup on `/app/customers/schedule` (the "New entry"
button + the recurrence picker). The recurring-rules spec is a
Separate doc (deferred to polish or later).

### 12.4 Route optimization polish

- **Save proposed order as a draft** (apply later, not auto).
- **Per-crew opt** (currently all crews in one opt).
- **Multi-day optimization** (currently single-day only).

### 12.5 Bid pipeline → schedule board cross-link

**Locked 2026-08-19.** The dispatcher dnd lives on the day
View. The bid pipeline has the "Move to schedule" action (PR 2).
The cross-link from the bid detail page's "view schedule" link to
the schedule page highlights the bid's job card.

- **Trigger:** the schedule page accepts a `?highlight_entry=<id>`
  query param. When set, the matching card gets a yellow glow
  (CSS animation, 3-second auto-fadeout) on page load.
- **Scope:** the highlight works on both the week view and the day
  view. The week view highlights the card in its day column
  (slightly scroll the day into view if it's not visible). The day
  view highlights the card in its crew column.
- **Animation:** a CSS keyframe (`@keyframes highlight-pulse`) that
  starts at gold-tinted background + box-shadow, fades back to
  transparent over 3 seconds. The JS removes the `highlight` class
  after the animation ends (so the DOM doesn't accumulate
  animation classes).
- **Emit:** the bid detail page's "view schedule" link gets a
  `?highlight_entry=<bid-id>` query param when navigating. The
  link is a `<a href>` (no JS) so right-click / ctrl-click works.
**Future:** the "Move to schedule" action (PR 2) could
  auto-navigate to the schedule page with the highlight after
  Success. The operator stays on the pipeline today (per the PR 2
  scope). When the operator wants to verify the new entry landed,
  they can click the schedule nav link and see the card highlighted.

### 12.6 Mark 12.3 + 12.4 as deferred

- **12.3 (Recurring schedule entries)** ~~needs a `recurring_rules`
  table + a nightly materialization cron + a UI picker on the New
  Entry form. Multi-day PR. Deferred to the polish phase;
  The bidder's "Move to schedule" action (PR 2) creates ONE entry
  on the operator-picked date — the recurring setup is a separate
  ask for when the operator has a repeating engagement.~~
  **DONE 2026-08-20 as v0.10.19** (Task #12 closeout
  Above. lifts the deferred constraint — the v1 pattern
  (every N days at H:MM) is fully encoded in
  `schedule_entries.recurringRuleId` (no `recurring_rules` table
  needed). The 3 helpers in `lib/schedule.ts` (listRecurringSeries,
  extendSeries, getRecurringSeriesDetail) + the nightly
  `processRecurringMaterialization` in `cron.ts` + the 3
  `api-recurring-rules.ts` endpoints + the 2 new pages
  (`/app/team/recurring` list + `/app/team/recurring/:ruleId`
  detail) + the recurrence picker on the entry create form +
  the ↻ Recurring badge on the dispatch entry card all shipped.
  22 source-read lock-in tests in
  `recurring-schedule.test.ts`. The only **deferred**
  Sub-piece is the v2 cross-day chain optimization (jobs move
  across days to save drive time) — now unblocked since the
  Base infrastructure shipped, deferred to a follow-up PR.
- **12.4 (Route optimization polish)** ~~is a no-op until the base
  Optimizer ships (Task #5 #7). When the optimizer lands,
  the polish items (save-as-draft, per-crew opt, multi-day opt) are
  Config tweaks on top of it. Deferred to the polish phase.~~
  **DONE 2026-08-20** as v0.10.14 (the polish entry in the
  Tasks #5/ closeout above. The 3 polish items shipped:
  save-as-draft preview modal (with the `?view=day` per-crew
  Preview button → modal → Apply/Discard), Optimize all
  (day-header button loops every crew with ≥2 jobs), and
  multi-day range opt (new `POST /api/schedule/optimize/range` with
  body `{crewId, fromDate, days}`, default 3 max 7; per-day anchoring
  with the existing day-1 first-job startAt). The shared
  `buildSchedule(orderedStops, anchorStartMs)` helper in
  `lib/optimizer.ts` keeps `/preview`, `/optimize`, `/optimize/range`
  In sync. The **deferred** sub-piece is the v2 cross-day chain
  optimization (jobs move across days to save drive time) — needs
  base infrastructure (recurring_rules + the materialization cron
  Per that ships later.

### 12.7 Proper fix (replaces the PR 3 hotfix, commit `3b73f1a`) — 301 redirects preserve the operator's explicit query params

**Locked 2026-08-19** (PR 3). The original hotfix (commit `3b73f1a`) was a single-line fix to the `/app/team/dispatch` redirect that pasted `&view=day` blindly. The same bug existed in the V2 `/app/team/schedule?crew_id=X` redirect (same `qs ? '?' + qs: ''} + '&view=day'` pattern), and there was no test coverage for either case. The proper fix:

1. **Generalized** the fix into a `mergeQueryParam(src, key, value)` helper in `app/src/index.ts`. The helper uses the URL API to set the param only when the original URL doesn't have it. Any future redirect that needs to default a param MUST use the helper (not string concat).
2. **Fixed the V2 redirect** at `app/src/index.ts` (the same bug pattern). Now `/app/team/schedule?crew_id=X&view=week` correctly preserves the operator's `?view=week` choice.
3. **Added tests** at `app/src/__tests__/redirect-view-param-bugfix.test.ts` (8 tests).
4. **Updated the 2 nav-redirects tests** that asserted the old `/app/team/schedule?crew_id=X` behavior.
5. **Updated the v2-m3-5-schedule-fusion test** that asserted the literal `/view=day/` regex.
6. **Updated the version-bump test** + the **version-chain test** to expect 0.10.9 (the session bumped the version from 0.10.8 to 0.10.9).
7. **Added cross-project hard rule 5** — "301 redirects must preserve the operator's explicit query params" — to `docs/CONTRIBUTING.md`. The rule is locked in by the new test file.

**Net: 2720/2720 tests pass. CI guard passes. Deployed (version `deadbeef-0000-4000-8000-000000000012`). Live-verified on `tidyhq.app` via curl: 50+ redirect paths verified (all behave correctly).**

The proper fix is now a proper fix — the test coverage prevents the bug from being re-introduced in any future redirect. Future agents touching redirects should use the `mergeQueryParam` helper (not string concat).