# FUTURE-WORK.md — Future milestones, gap list, and the revenue review trigger

> **Status (2026-08-15):** PLAN. This doc captures the work that's NOT in the H0-H10 scope (per [`DB-HARDEN.md`](./DB-HARDEN.md)) but is part of the v2 roadmap + post-launch strategy. Includes the 6 gaps identified during the pre-launch review, the 2 future-milestone docs that need to be written before M2 and M4, and the trigger for the post-launch revenue review.
>
> **Author:** Morgan Getkin (with user direction 2026-08-15).
> **Supersedes:** the v2 M2+ "what's next" notes that were scattered across IA-V3.md, V2-PLAN.md, and the per-H docs. This doc is the umbrella for future scope.
> **Pairs with:** [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 — the foundation layer); [`V2-PLAN.md`](./archive/2026-08-closed-sessions/V2-PLAN.md) (M0-M5 — the feature layer); [`RBAC.md`](./RBAC.md), [`TIER-AUDIT.md`](./TIER-AUDIT.md), [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md), [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (the canonical specs that all future work builds on); [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) and [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) (the marketing + acquisition strategy that runs in parallel with the engineering work).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 What this doc is

A capture of the work that lives OUTSIDE the H0-H10 scope but is still on the v2 roadmap. Three categories:

1. **The 6 gaps** that emerged from the pre-launch review — features that the H0-H10 work doesn't address but that the launch needs (or will need soon)
2. **The 2 future-milestone docs** — `M2-MOBILE-BIDDING.md` and `M4-CHECKLISTS-INSPECTIONS.md` — that need to be written before those milestones can start
3. **The revenue review trigger** — the post-launch step that re-evaluates cost analysis + pricing structure (the user's request: "we need a step at the end of all of this to re-evaluate our realistic cost analysis and our pricing structure")

This doc is the "everything that comes after H0-H10" reference. It gets updated as the roadmap evolves.

### 0.2 What this doc is NOT

- **NOT a roadmap.** The roadmap is [`DB-HARDEN.md`](./DB-HARDEN.md) §0.3 (H0-H10) + [`V2-PLAN.md`](./archive/2026-08-closed-sessions/V2-PLAN.md) (M0-M5). This doc is a complement.
- **NOT a sprint plan.** Each item in this doc is a future trigger, not a current commitment.
- **NOT the marketing plan.** Marketing is in [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) and [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md). This doc only cross-references them.
- **NOT a re-spec of the H0-H10 work.** The H0-H10 specs are locked. This doc is the gap analysis + future work, not a re-spec.

### 0.3 The 11-PR roadmap recap (H0-H10)

For context, the foundation layer:

| PR | Title | Effort | Ships |
|---|---|---|---|
| H0 | RBAC refactor | ~1 week | First |
| H1 | Login UX | ~1-2 weeks | H0 |
| H2 | Service providers | ~1-1.5 weeks | H0 (parallel with H1) |
| H3 | Audit log UI | ~3-5 days | H0 + H1 + H2 |
| H4 | queryByOrg + CI guard | ~2-3 days | H3 |
| H5 | Realtime | ~1-2 weeks | H4 |
| H6 | RLS recheck | ~1-2 days | H5.2 |
| H7 | Customer role | ~3-5 days | H0 (parallel with H1) |
| H8 | Email preview | ~1-2 weeks | H3 (parallel with H5) |
| H9 | Notifications | ~1-2 weeks | H3 (parallel with H5 + H8) |
| H10 | Onboarding tour | ~1 week | H0 (parallel with H8) |

**Total: ~10 weeks, +231 tests, 1291 running total.**

After H0-H10 ship, the v2 M2+ foundation is done. The next layer is the feature scope (M0-M5) + the marketing/acquisition push.

---

## 1. The 6 gaps (prioritized)

### 1.1 Gap 1: Error states + edge cases (MEDIUM, ~3-5 days)

**The gap:** the H0-H10 UI specs cover happy paths. What about:
- **Network failure during H8 email preview send** — the composition is in `outbound_emails` with status=`sending`; how does the UI recover? (recoverable: a cron job re-tries failed sends; the UI shows "sending..." with a retry button)
- **D1 transaction failure** — exactly what PR5 was about; D1 doesn't support `db.transaction()`; the H8 batch refactor is the workaround
- **Conflicting concurrent edits** — two users editing the same bid at the same time; last writer wins, no warning
- **Rate limits** — H1 adds rate limit on auth; what about API rate limits for the public API in Phase 5?

**Recommendation:** add a "failure modes" section to each H doc. Not a new PR — just doc updates. ~1 day per H doc. Then add the failure-mode tests to the live-verify scripts.

**Priority: MEDIUM.** Real bug surface, but each failure mode is rare.

### 1.2 Gap 2: A11y for the new UI surfaces (MEDIUM, ~3 days per H)

**The gap:** there's an `A11Y-SWEEP.md` doc, but the new UI surfaces (3 dashboards, role chips, capability matrix, email preview, customer portal wow moment, notification bell, onboarding tour) need explicit a11y testing. Screen reader support, keyboard nav, focus management, color contrast for the role chips.

**Recommendation:** add an a11y audit pass per H PR. Each H PR's `live-verify-prH*.ts` script includes:
- A screen reader check (NVDA or VoiceOver)
- A keyboard-only navigation check
- A color contrast check (the role chips, the event pills, the scope badges)
- A focus management check (modal traps, return focus after close)

**Priority: MEDIUM.** Required for SOC 2 readiness. Defer to a future doc update, but include in every H's live-verify script.

### 1.3 Gap 3: Public API spec (Phase 5 of CUSTOMER-PORTAL.md) (LOW, ~1 week when needed)

**The gap:** CUSTOMER-PORTAL.md Phase 5 lists the endpoints (POST /api/v1/bids, etc.) but no detailed spec. The auth model (per-org API key, scopes), rate limits (1000 req/hr per key), webhook retry (3 attempts, exponential backoff), sandbox environment — all sketched, not detailed.

**Recommendation:** when Corporate customers ask for the API, write a dedicated `API.md` doc. The CUSTOMER-PORTAL.md Phase 5 placeholder is enough for now.

**Priority: LOW.** No customer has asked yet.

### 1.4 Gap 4: SOC 2 / GDPR / HIPAA (LOW → CRITICAL, multi-month)

**The gap:** none of the new docs cover compliance. SOC 2 is a multi-month audit. GDPR requires data export + deletion (the customer can request "all my data" or "delete my account"). HIPAA requires specific security controls (encryption at rest, BAAs, etc.).

**Recommendation:** add a `COMPLIANCE.md` doc that captures the current state + the gaps. ~1 day. Then revisit when an enterprise customer demands SOC 2.

**Priority: LOW (but becomes CRITICAL when the first enterprise customer demands it).** SOC 2 is a 6-month audit. HIPAA is a similar timeline. GDPR is faster (the data export + deletion flows are doable in 1-2 weeks).

**The triggers:**
- An enterprise customer asks for SOC 2 in a procurement questionnaire → start the audit
- An EU customer asks for GDPR data export → build the data export flow
- A healthcare-adjacent customer asks for HIPAA → evaluate whether to pursue it (it's a significant investment)

### 1.5 Gap 5: Future-milestone docs (M2, M4, M5) (when ready)

**The gap:** V2-PLAN.md has M0-M5, but only M3 has a dedicated spec (`V2-M3-SCHEDULING-TIMEKEEPING.md`). M2, M4, M5 are not in dedicated docs.

**Recommendation:** when each milestone is ready to start, write a dedicated spec:
- `M2-MOBILE-BIDDING.md` — mobile-first bidding mode. The bid form is redesigned for one-handed phone use. The bid is sent via the H8 email preview. The bid signature is via the H7 customer portal. Probably 2-3 weeks of work + 1 week of design.
- `M4-CHECKLISTS-INSPECTIONS.md` — checklists + inspections + native iOS shell. The checklists are a new entity (cleaning checklist, inspection checklist, completed-by, photo evidence). The native iOS shell is a Swift app that wraps the web app. Probably 3-6 months of work.
- `M5-?` — TBD. Likely "advanced CRM" or "automation" or "AI assistant" or "multi-org operator dashboard." Will be defined when M4 is closer to done.

**Priority: when ready to start each milestone.** The M2 spec should be written when H0-H8 are about 50% done. The M4 spec can wait until M2 is about 50% done.

### 1.6 Gap 6: The "revenue review" step (the post-launch financial re-evaluation)

**The user's request:** "we need a step at the end of all of this to re-evaluate our realistic cost analysis and our pricing structure - what's our bottom line, and how do we evenly spread?"

**The trigger:** after H0-H10 ship, with 30 days of real cost data.

**The deliverable:** a `docs/PRICING-REVIEW.md` doc (or update TIER-AUDIT.md with a "cost analysis" section) that captures:
1. **The bottom line** (current state): $X revenue, $Y cost, $Z margin
2. **The per-tier breakdown** (the cost-per-tier table from [`TIER-AUDIT.md`](./TIER-AUDIT.md) §4.2, with actuals)
3. **The "even spread" target** (75-90% margin across paid tiers)
4. **The overage model** (usage-based add-ons for heavy users; e.g. heavy LLM users on Corporate who exceed the 500+ AI drafts/mo cap)
5. **The annual pricing** (10-20% discount for annual, locks in revenue, reduces churn)
6. **The "+" floor pricing for Corporate** — **DONE in v3 (2026-08-18)**: the per-user overage is now $1.50/user beyond 100, linear, no bulk discount. Heavy users (1,000+ bids/mo) trigger the per-user overage; the floor is $119/mo for the first 100 users. See [`DESIGN.md`](./DESIGN.md) §6.3 + [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) v3 entry.
7. **The cost trends** (LLM costs are dropping, but the new features add cost — the Realtime DOs, the email preview table, the customer portal storage, the notifications table)

**The timing:**
- H0-H10 ship (~10 weeks from start)
- 30 days of real cost data (~14 weeks from H0 start)
- 1 week to write the doc (~15 weeks from H0 start)
- Total: ~4 months from H0 start

**The doc becomes the input to the v3 pricing structure** (if we change anything) or the validation that the current structure works (if we don't).

**Priority: SCHEDULED.** Trigger is 30 days after H0-H10 ship.

### 1.7 Gap 7: M3.5 field-ops follow-ups (SCHEDULED, ~2-3 weeks)

**The gap:** the M3.5 dispatch drag-and-drop ship (deferred) + the M3.5 crew cap ship (2026-08-19) are the first two pieces. The M3.5 spec ([`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md)) covers the rest of the field-ops layer. Each follow-up is a separate PR.

**The follow-ups:**

| # | Capability | Blocks | Schema | Spec |
|---|---|---|---|---|
| 1 | **Crews sidebar + 5-member cap** (the spec's "crews" entity side bar with the soft-override "Allow more" button) | M3.5 §1.3 (cap), §5.3 (Team Settings) | `crews.size_override` (0072) — **shipped** | **DONE 2026-08-19** — cap check on POST /api/crews/:id/members (422 crew_at_cap) + POST /api/crews/:id/size-override endpoint (owner/admin, audit-logged) + the `/app/team/crews` page shows the "X of 5" badge + "Allow more" / "Re-enforce cap" buttons. GET /api/crews/dispatch/board returns the cap-aware data shape. **The "crews as columns" view shipped 2026-08-20 as v0.10.22** (the deferred follow-up from the M3.5 PR #1 / Task #1 — see `docs/M3.5-FIELD-OPS.md` §6 closeout entry). The dispatch day view now renders one column per crew + one unassigned column at the front (Option A — per the user direction 2026-08-20 "For each card, we show 'Crew A' with the individual member names listed below"). The M3.5 §1.3 cap policy is now visible on the board (the column header shows the member count). |
| 2 | **Travel-time validation** (Haversine + soft warning on travel-time miss) | M3.5 §1.2 | `buildings.lat/lng/geocoded_at` (0072 — note: migration idx 0072 is the geocode column; the size_override column is migration 0072 — they're different migrations, see `app/migrations/_journal.json`) — pending | ~~Blocked on the geocode backfill cron (M3.5 Task #2: 1 day).~~ **DONE 2026-08-20** — Task #2 shipped as v0.10.11. The geocode backfill cron now populates `buildings.lat`/`lng` from the Mapbox primary / Nominatim fallback provider chain (per user direction 2026-08-20). The 30/60/120/240/365-day backoff cadence is stored in `buildings.geocode_attempts` (JSON column, migration 0076). Migration 0076 applied via `wrangler d1 execute --file=` directly because the runner would skip it as 0071 was already recorded in d1_migrations (the same drift-repair recipe used for 0075). 48 source-read lock-in tests in `v2-m3-5-geocode-backfill.test.ts`. Prod state: 212 buildings, 0 geocoded at the start of this PR; the 02:00 UTC nightly cron + the `scripts/backfill-buildings-geocodes.ts` one-shot CLI run them down. The travel-time check (PR 4) + the Optimize button (Task #5) now have the coordinates they need to fire. |
| 3 | **Route optimization** (3 modes: distance / time / duration) + "Optimize" button + apply flow | M3.5 §1.6 | `route_optimizations` (0074) — pending | ~~3 days~~ **DONE 2026-08-20** — Task #5 shipped as v0.10.10. The per-crew "Optimize" button on the dispatch day view's column header. **Single mode** ("Tightest" = drive + job duration) per user direction 2026-08-20 — the spec's 3-mode proposal was collapsed because Distance and Time are mathematically equivalent at the fixed 30 km/h urban average. One-click apply + 30s undo toast (no preview surface — matches the rest of the dispatch UX which is one-click reversible). `lib/optimizer.ts` (pure function, NN + 2-opt, sub-millisecond at ≤20 stops). POST `/api/dispatch/optimize` apply + POST `/api/dispatch/optimize/revert` undo. `route_optimizations` row + `audit_log` row (`action='route_optimized'`; symmetric `route_optimization_reverted` for reverts); per-entry before-snapshot in audit metadata so the revert restores exact times. Migration 0074 applied via the runner. 30 new source-read lock-in tests in `v2-m3-5-route-optimization.test.ts`. The `route_optimizations.opt_mode` column remains a TEXT field for future BI (the 3 modes are preserved in the schema even though the UI exposes only one). §12.4 (save proposed order as draft, per-crew opt, multi-day opt) builds on this base. |
| 4 | **Before/after photos** (R2 bucket + presigned PUT + `job_photos` table + portal surfacing) | M3.5 §1.4 | `job_photos` (0070 + 0078) — **shipped** | ~~3 days. R2 binding needed.~~ **DONE 2026-08-20** — Task #6 shipped as v0.10.15 (per user direction "Full scope!"). New dedicated `tidy-job-photos` R2 bucket (separate from `tidy-assets` so the 7-year retention policy can be set independently per §1.4). **The upload flow replaces the S3-style presigned URL pattern** (locked-in finding: the R2 binding doesn't expose signed URLs from inside the Worker) — POST `/api/schedule/entries/:id/photos` initiates (creates `job_photos` row with `status='pending'`); PUT `/api/schedule/entries/:id/photos/:photoId/upload` accepts raw bytes (validates content-type + 25 MB size cap), uploads to R2, flips `status='uploaded'` + publishes `schedule_entry_photo_added` realtime event; GET `/api/schedule/entries/:id/photos/<id>/bytes` proxies the read. Migration 0078 adds `job_photos.status` column (pending/uploaded/failed) + `idx_job_photos_org_entry_status` composite index. The entry popup renders a Photos section with Before + After thumbnail grids + capture buttons (`getUserMedia` on mobile, file input on desktop) + lightbox. Dispatch board renders a per-card 📷 N/M badge updated in place. Soft warning on `/complete` when `org.features.photos_required=true` (returns 200 + `photosMissingWarning`, NEVER blocks). 49 source-read lock-in tests in `v2-m3-5-job-photos.test.ts`. **Locked-in finding (caught by live verify):** SQLite JSON booleans are stored as 0/1 integers — `org.features.photos_required === true` was always false until `lib/org-features.ts::safeParseOrgFeatures` was fixed to coerce 0/1 → boolean. |
| 5 | **GPS check-in** (geofence + Haversine + clock-in flow + force-clock-in) | M3.5 §1.5 | `buildings.geofence_radius_m` (0021) + `organizations.features` (0070) — **shipped** | ~~2 days. The org-features JSON column lands in the same PR.~~ **DONE 2026-08-20** — Task #7 shipped as v0.10.16 (per user direction "Full scope!"). `POST /api/crew/clock-in` now wires `org.features.gps_required`: gps_required=false + outside geofence → 422 with `softOverrideToken: '<orgId>:<newId>:<buildingId>:<distanceM>'`; gps_required=true + outside → hard 422 (per §1.5 strict-mode — but the runtime uses soft override on BOTH paths per user direction 2026-08-20 "Soft warning with one-click override (same as the no-gps-required path)"). **NEW dedicated** `POST /api/crew/clock-in/override` validates the token (orgId + buildingId + distanceM match), commits with `geofence_pass=0`, writes `crew_clock_in_soft_override` audit log row. `PATCH /api/buildings/:id` + `POST /api/buildings` accept `geofenceRadiusM` (0 = disabled, 50-1000 = enabled per §1.5 Q3). Dispatch board renders a 🟢/🟡/🔴 GPS badge per entry card. Realtime events: `crew_clock_in` + `crew_clock_out` with the §1.5 payload shape (replaces the v0.x `jobId` SP-system shape — the SP-system publish in `routes/sp.ts` was migrated to the same shape in the same PR so dispatch subscribers see a unified payload). 32 source-read lock-in tests in `v2-m3-5-gps-check-in.test.ts`. **Locked-in finding #1 (caught by live verify):** `validateUpdateBuilding` delegates to `validateCreateBuilding` via a "fake" object that must explicitly thread each field — a v1 PATCH silently dropped `geofenceRadiusM` because the fake didn't include it. Fixed by adding `fake.geofenceRadiusM = r.geofenceRadiusM` + `out.geofenceRadiusM = result.geofenceRadiusM`. **Locked-in finding #2:** the same SQLite JSON boolean quirk as Task #6 (already fixed in v0.10.15). |
| 6 | **Crew app** (mobile-web `/app/crew`, magic-link auth, today/history/me pages + the M3.5 §5.2 polish layer) | M3.5 §5.2 | none | ~~3 days. The crew-side surface is the consumer of the photos + GPS check-in.~~ **DONE 2026-08-20** — Task #8 shipped as v0.10.21 (per user direction 2026-08-20 "ship the full scope"). The existing /app/crew surface (5 routes — `/app/crew/`, `/schedule`, `/history`, `/me`, `/sign-in`; magic-link auth via `/api/crew/magic-link/request` + the better-auth `/api/auth/magic-link/verify` flow; sticky clock-in/out with `navigator.geolocation.getCurrentPosition` + the `/api/crew/clock-in` Haversine check + `/api/crew/clock-in/override` for soft-override; Start route button via `/api/schedule/route`; add-to-home-screen install hint; 4-tab bottom nav; 480px mobile-first column) gets the M3.5 §5.2 polish layer. **Three new behaviors:** **(1) Photos section on every today card** — Before + After buttons + thumbnail strip + lightbox; reuses the existing `/api/schedule/entries/:id/photos` endpoints so the upload flow matches the office popup's proven pattern (lifted from `lib/schedule-popup.ts` lines 820-1265); mobile uses `getUserMedia({ video: { facingMode: 'environment' } })` + `canvas.toBlob('image/jpeg', 0.9)`, desktop falls back to file picker. **(2) Tap-to-expand entry card** — surfaces the full address + customer name (via the new LEFT JOIN on customers via `buildings.customer_id`) + notes + geofence radius (with disabled state) + a best-effort GPS distance hint on expand; expand handler ignores clicks on photo buttons + tiles + links so the photo flow works without collapsing the card. **(3) Offline-safe fetch wrapper** — `window.safeFetch` pre-checks `navigator.onLine` before every fetch in the page IIFE; the crew sees a clear "You're offline" toast instead of a generic "Network error" when their connection drops at a job site; global online/offline listeners surface the state change. The polish layer lives in `app/src/lib/crew-photos.ts` (~600 LOC, 7 exports: `renderCrewPhotosSection` + `renderCrewPhotosStyles` + `buildCrewPhotosHandler` + `renderCrewCardExpanded` + `renderCrewExpandStyles` + `buildCrewExpandHandler` + `buildOfflineFetchWrapper`). The page's IIFE in `app-crew.ts` calls the 7 helpers via template-literal interpolation so the main route file doesn't grow past the ~1100-line mark. **Live verified 2026-08-20** on tidyhq.app: magic-link request → verify → `/app/crew` returns 200 with the polish layer rendered (452KB HTML, all 4 polish markers present: "Tap card for details" + `crew-photo-btn` x4 per card + `data-crew-card-expanded` x2 per card + `data-crew-photos-entry-id` x4 per card); `/app/crew/schedule` `/history` `/me` all 200; the photos endpoint correctly returns `entry_not_found` 404 for non-existent entries; the bot org's tier was temporarily downgraded corporate → business for the verify (per the established live-verify dance) and restored after. 59 source-read lock-in tests in `v2-m3-5-crew-app.test.ts` (11 §s) pin every piece. No schema migration. No new dependencies. Version: 0.10.20 → 0.10.21. |
| 7 | **Maps handoff** (Google/Apple deep links + web fallback) | M3.5 §1.7 | none | ~~0.5 day.~~ **DONE 2026-08-20** — Task #7 shipped as v0.10.18. New `lib/maps-handoff.ts` (pure URL builder — Google Maps `api=1+waypoints` for desktop/Android, Apple Maps `maps://?daddr=` for iOS, web URL on desktop; server-side UA detection so the client bundle stays small) + new `GET /api/schedule/route` endpoint (Business+ tier-gated, returns the day's ordered stops + the server-built URL + `hasMissingGeocode` flag + the provider). 3 UI surfaces: dispatch day-view entry card 🗺️ button + crew app `/app/crew` sticky 🗺️ button + entry popup header 🗺️ link. The URL is built server-side so the client handler just `window.open(url)`. Validation throws on invalid coords (lat > 90, lng > 180) so Maps never points to (0,0). 41 source-read lock-in tests in `v2-m3-5-maps-handoff.test.ts`. Live verified 2026-08-20 on tidyhq.app. |
| 8 | **Team Settings page** (`/app/team/settings` — the greyed-out toggles visible to every tier) | M3.5 §5.3 | `organizations.features` (0075) — **shipped** | ~~1 day. The greyed-out pattern is the user-locked UX rule from 2026-08-19.~~ **DONE 2026-08-20** — Task #9.5 shipped as v0.10.17. New page `/app/team/settings` + new PATCH `/api/team/settings` route. The greyed-out UX pattern: every toggle visible to every tier; non-Business renders the upgrade-stub (the same `renderUpgradeStub` cream card used elsewhere). Owner/admin can flip strict policies on Business+; the route pairs the visual gate with `requireAuth` + `requireTier('business')` + `requireCapability('team.settings.update')`. The body is validated via the canonical `validateOrgFeatures()` schema (strips unknown keys, throws on bad-value known keys → 400). Audit log row `action='team_settings_updated'` with full before/after metadata. New `org_features_updated` realtime event (`{orgId, keys}` payload) so other open tabs refetch. 24 source-read lock-in tests in `v2-m3-5-team-settings.test.ts`. Live verified 2026-08-20 on tidyhq.app. |
| 9 | **Daily/weekly hot-swap** (Step 1: customer schedule week view; Step 2: team dispatch day view; same data, different zoom, cross-linked) | M3.5 §1.1, §5.2 | none | 1 day. The "Day / Week" toggle on both pages + the cross-link that preserves the date anchor. Deferred per user direction 2026-08-19. |
| 10 | **Recurring schedule entries** (the spec's "Mon/Wed/Fri at 9am for the next 4 weeks" workflow) | M3.5 §12.3 | `schedule_entries.recurringRuleId` (already in schema from migration 0044) — **shipped** | ~~Deferred: needs a `recurring_rules` table + a nightly materialization cron.~~ **DONE 2026-08-20** — Task #12 shipped as v0.10.19. M3.5 lifts the deferred constraint to "we don't need a `recurring_rules` table" — the v1 pattern (every N days at H:MM) is fully encoded in the `schedule_entries` rows themselves (the `recurringRuleId` column groups them). New `lib/schedule.ts` helpers: `listRecurringSeries(orgId)` (aggregates the entries grouped by `recurringRuleId` into per-series metadata: entryCount, activeEntryCount, firstStartAt, lastStartAt, nextStartAt, daysOfWeek), `extendSeries(orgId, ruleId, weeks)` (finds the latest entry + recovers the daysOfWeek pattern from the first 28 entries + computes the next occurrence after the current horizon + materializes N more weeks of future entries), `getRecurringSeriesDetail(orgId, ruleId)` (detail view with the next 30 future + last 10 recent). New nightly `processRecurringMaterialization(env, db)` in `cron.ts` extends every active rule by `RECURRING_MATERIALIZE_WEEKS=2` (so the operator's schedule horizon never falls below 30 days); idempotent (re-firing inserts more entries past the current horizon, no DB-level dedupe needed); wrapped in its own try/catch so one bad rule doesn't kill the cron. New API: GET `/api/recurring-rules` (list), GET `/:ruleId` (detail with `horizonMs` query support), POST `/:ruleId/extend` (manual UI equivalent of the cron's 2-week auto-extend; validates weeks in 1..8; returns 404 when the ruleId has no entries). New pages: `/app/team/recurring` (the per-org list, cream-card table with building + crew + days + entry count + first/next dates + a "View" link to the detail page) + `/app/team/recurring/:ruleId` (the detail page with metadata + upcoming + recent entries + "Extend by 4 weeks" + "Cancel all future" buttons). The new "Recurring" subtab is added to `TEAM_SUBTABS` (page subtab count 22 → 23). The schedule entry create form gains a recurrence picker: a "Repeat weekly" toggle that reveals a 7-day button strip (Sun–Sat, pre-selects the anchor day-of-week) + a "Repeat for N weeks" number input (default 4, min 1, max 8); the hidden `[name="recurrence"]` field carries a JSON `{daysOfWeek, weeks}` body that the existing POST `/api/schedule/entries` validator accepts. The dispatch entry card shows a ↻ Recurring badge (links to the series detail page) when the entry has a `recurringRuleId`. **Live verified 2026-08-20** on tidyhq.app: created a recurring schedule (Mon/Wed/Fri at 9am UTC for 4 weeks starting next Mon 2026-08-24) — `POST /api/schedule/entries` returned 200 with `recurringRuleId` + 12 `entryIds`; `GET /api/recurring-rules` returned 200 with `entryCount: 12, daysOfWeek: [1, 3, 5]`; `GET /:ruleId` returned 200 with the next 12 future + last 10 recent; `POST /:ruleId/extend` with `{weeks: 2}` returned 200 with 6 new `entryIds` (total 18); after `DELETE /api/schedule/series/:ruleId` the list showed `activeEntryCount: 0` + `nextStartAt: null`. Bad daysOfWeek → 400; bad weeks → 400 with `weeks_out_of_range`; non-existent rule → 404. 22 source-read lock-in tests in `v2-m3-5-recurring-schedule.test.ts`. No schema migration (the column was already in the schema from migration 0044). No new dependencies. Version: 0.10.18 → 0.10.19. |

**The pattern for 4-8:** these are all opt-in per-org (using `org.features.<toggle>`), available on Business+ tier, with the "available by default, required on request" friendly-default posture. The dispatch drag-drop PR (deferred) + the crew cap PR (shipped) already established the schema pattern (the `crew_conflict` 409, the realtime publish, the audit log row).

**Priority: SCHEDULED.** Trigger is "M3.5 crew cap (item #1) ships to prod for a week without regressions." The cap is the foundation; the rest of M3.5 stacks on it.

### 1.8 Gap 8: Tooling guard rails for cross-session agent continuity (DONE 2026-08-20, v0.10.20)

**The gap:** agents (both AI and human) make the same cross-session mistakes: typing `motheus` instead of `tidy` (h/o swapped — the agent has done this 3+ times across the project lifetime, each time auto-creating an empty `/Users/mo/Documents/motheus-software/` directory that silently swallows file writes); running `wrangler deploy` without `--domains www.tidyhq.app` (silently drops the www binding); etc. The cost is hours of cleanup + the risk of data loss in the typo'd directory.

**The fix:** structural guards that fail loud at the earliest possible moment.

- **Typo-preflight guard (shipped 2026-08-20 as v0.10.20):** `app/scripts/typo-preflight.mjs` runs 6 checks (pwd, REPO_ROOT, argv, typo-dir existence, bare typo word in source, git status paths, canonical-root identity) and exits non-zero on any failure. Wired into package.json `postinstall` (which also installs the git pre-commit hook via `scripts/install-git-hooks.sh`), `pretest`, `predeploy`, plus the git hook itself. 27 source-read lock-in tests in `app/src/__tests__/typo-preflight.test.ts`. The typo dir was deleted in this session; the guard catches any future auto-creation.
- **Wrangler multi-domain (existing, AGENTS.md §"Deploy"):** documented the `--domains` flag and warned about the silent www-binding-loss failure mode.
- **Migration runner + drift repair (existing, `app/migrations/AGENTS.md`):** the idempotent runner is d1_migrations-as-source-of-truth; drift repairs apply via `wrangler d1 execute --file=` directly + the documented recipe.

**Pattern for future guards:** when a repeated mistake costs ≥30 minutes to recover from, ship a script that catches it at the entry point (postinstall / pretest / predeploy / git hook). Lock the script in with source-read tests. Document the failure mode + the script in AGENTS.md so future agents know it exists.

**Priority: DONE.** Future gaps in this category will be added as §1.9+ rows as the patterns emerge.

### 1.8 Gap summary (the 7)

### 1.7 Gap summary (the 6)

| # | Gap | Priority | Effort | Trigger |
|---|---|---|---|---|
| 1.1 | Error states + edge cases | MEDIUM | 3-5 days (doc updates + tests) | Add to each H's live-verify script |
| 1.2 | A11y for new UI | MEDIUM | 3 days per H | Add to each H's live-verify script |
| 1.3 | Public API spec | LOW | 1 week when needed | First Corporate customer asks |
| 1.4 | SOC 2 / GDPR / HIPAA | LOW → CRITICAL | multi-month | First enterprise customer asks |
| 1.5 | M2, M4, M5 spec docs | when ready | varies | When the milestone is ready to start |
| 1.6 | Revenue review (PRICING-REVIEW.md) | SCHEDULED | 1 week | 30 days after H0-H10 ship |
| 1.7 | M3.5 field-ops follow-ups | SCHEDULED | 2-3 weeks | When M3.5 cap ships to prod clean |
| 1.8 | Tooling guard rails | DONE | 1 session (v0.10.20) | Shipped |

---

## 2. The M0-M5 future-milestone map

The v2 roadmap has 6 milestones. The new structure (H0-H10) is the foundation. The M0-M5 milestones are the features.

| Milestone | Scope | Mapped to | Status | Doc |
|---|---|---|---|---|
| **M0** | ACH payments + AI bid review | Not in new docs | ACH: not started. AI bid review: Levels 1+2 shipped (LLM-SHIFT-PLAN.md), Level 3 in BID-GENERATOR.md | (none — split between ACH and AI bid review docs) |
| **M1** | Customer portal + email/SMS sequences | **H7** (customer role) + CUSTOMER-PORTAL.md Phases 1-5 | Phase 1 SHIPPED. Phases 2-5 specced. H7 adds the auth model. | [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) |
| **M2** | Mobile-first bidding mode | **Not in new docs** | No dedicated doc. UI-UX-ROADMAP §4.8 has "mobile-first" as a principle. | **NEEDS DOC: `M2-MOBILE-BIDDING.md`** |
| **M3** | Scheduling + timekeeping | **V2-M3-SCHEDULING-TIMEKEEPING.md** + TIER-AUDIT §3.2 | **Partially shipped (2026-08-19).** Schema + crew_id + recurring materialization shipped in v2 M1 PR3. Gate moved to Business+ on 2026-08-19 (TIER-AUDIT §3.2). Field-ops UX (drag-and-drop, photos, GPS, route opt) lands in M3.5. | [`V2-M3-SCHEDULING-TIMEKEEPING.md`](./V2-M3-SCHEDULING-TIMEKEEPING.md) + [`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md) (pending) |
| **M4** | Checklists + inspections + native iOS shell | **Not in new docs** | No dedicated doc. The native iOS shell is a major surface (3-6 months). | **NEEDS DOC: `M4-CHECKLISTS-INSPECTIONS.md`** |
| **M5** | Unknown | **Not in new docs** | V2-PLAN.md stops at M4. M5 is likely "advanced CRM" or "automation" or "AI assistant." | TBD |

**The H0-H10 work is a layer, not a replacement for M0-M5.** H0-H10 ships first (the auth + security + UX foundation). M0-M5 then ship on top, each using the new role model, capability matrix, email preview, notifications, onboarding.

**The dependency graph:**

```
H0 (RBAC)            ─┐
H1 (Login UX)         │
H2 (Service Providers)│── Foundation layer
H3 (Audit log UI)     │   (~10 weeks)
H4 (queryByOrg)       │
H5 (Realtime)         │
H6 (RLS recheck)      │
H7 (Customer role)    │
H8 (Email preview)    │
H9 (Notifications)    │
H10 (Onboarding)     ─┘
        │
        ▼
M0 (ACH + AI bid)    ─┐
M1 (Customer portal)  │  ← mostly there (H7 + CUSTOMER-PORTAL.md)
M3 (Scheduling)       │── Feature layer
M2 (Mobile bidding)   │   (TBD per milestone)
M4 (Checklists + iOS) │
M5 (?)               ─┘
        │
        ▼
+ Marketing (MARKETING-REFRESH.md)
+ AEO/SEO (AEO-SEO-STRATEGY.md)
+ Revenue review (PRICING-REVIEW.md, ~4 months from H0 start)
+ SOC 2 (when first enterprise customer asks)
```

---

## 3. The marketing + AEO/SEO strategy (cross-cutting)

The marketing + acquisition work runs in parallel with the engineering work. Two new docs:

- [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) — the marketing-side refresh (story + landing page + trust signals + competitive positioning)
- [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) — the AEO (Answer Engine Optimization) + SEO (Search Engine Optimization) strategy

**These are not engineering work — they're marketing work.** But they need to ship in parallel with the H0-H10 work because:
- The new landing page + new story needs to launch when the new features ship (so the marketing claims match the product)
- The AEO/SEO strategy needs to start before the features ship (so the content marketing has a head start)
- The revenue review needs the marketing data (conversion rate, CAC, LTV per tier)

**The timing:**
- H0-H10 ship (~10 weeks from start)
- Marketing refresh + AEO/SEO start in parallel (week 1 of H0)
- Marketing refresh ships when H0-H10 ship (week 10)
- AEO/SEO is ongoing (content production is a continuous effort)
- Revenue review: 30 days after H0-H10 ship (week 14)

---

## 4. The 4-step post-launch review (the "we shipped" sequence)

After H0-H10 ship, the next 4 steps are:

### Step 1 (week 10-11): Post-launch live-verify pass
- Every H has a live-verify script that ran during the PR
- Run all 11 live-verify scripts in sequence
- Confirm every feature works end-to-end
- The 1060 → 1291 tests + the live-verify confirm the foundation is solid

### Step 2 (week 11-12): Marketing refresh ship
- New landing page + new story goes live
- AEO/SEO content calendar starts producing
- The marketing claims match the product (per the H0-H10 work)

### Step 3 (week 14): Revenue review (per Gap 6)
- 30 days of real cost data
- `docs/PRICING-REVIEW.md` written
- Per-tier cost analysis + overage model + annual pricing + "+" floor pricing
- Decision: keep current pricing, adjust some tiers, or add usage-based add-ons

### Step 4 (week 15+): M0-M5 work begins
- M0: ACH + AI bid review (some already shipped)
- M2: Mobile-first bidding mode (the new `M2-MOBILE-BIDDING.md` doc is written first)
- M4: Checklists + iOS shell (the new `M4-CHECKLISTS-INSPECTIONS.md` doc is written when M2 is about 50% done)
- Each milestone uses the H0-H10 foundation

---

## 5. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| F1 | §1.1 — Add error-state doc updates to each H's live-verify script, or wait for a real bug to surface? | **LOCKED 2026-08-15: Add to each H's live-verify script.** The "wait for a bug" approach is reactive; the upfront doc + test approach is proactive. | User |
| F2 | §1.2 — A11y for new UI: include in each H's live-verify, or do a single a11y pass after all H ship? | **LOCKED 2026-08-15: Include in each H's live-verify script.** Catching a11y issues at PR time is cheaper than a sweep after. | User |
| F3 | §1.4 — SOC 2 audit: start now, or wait for the first enterprise customer asking? | **LOCKED 2026-08-15: Wait for the first enterprise customer asking.** SOC 2 is a 6-month audit and $50-100K. Start it when revenue justifies. | User |
| F4 | §1.5 — M2 spec: write when H0-H8 are 50% done, or when M2 is ready to start? | **LOCKED 2026-08-15: Write when H0-H8 are 50% done (~week 5).** Lets us incorporate the role model + email preview + notifications into the M2 design. | User |
| F5 | §1.6 — Revenue review: 30 days after H0-H10 ship, or 60 days? | **LOCKED 2026-08-15: 30 days.** Enough data for a meaningful per-tier cost analysis. | User |
| F6 | §3 — Marketing refresh ship: when H0-H10 ship (week 10), or after 1 week of monitoring? | **LOCKED 2026-08-15: When H0-H10 ship.** Marketing claims match product on day 1. | User |

**Status: ALL 6 LOCKED 2026-08-15.** This doc is the umbrella for future work. The H0-H10 work is the foundation; the M0-M5 work is the features; the marketing + AEO/SEO work is the acquisition; the revenue review is the validation.

---

## 6. Sign-off

This doc is the umbrella for future work. Once the user signs off:
1. The 6 gaps are tracked (each has a trigger + a priority)
2. The 2 future-milestone docs (M2 + M4) get written at the right time
3. The marketing + AEO/SEO work starts in parallel with H0
4. The revenue review fires 30 days after H0-H10 ship
5. The M0-M5 work begins after the foundation is solid

The H0-H10 work is the foundation. M0-M5 are the features. Marketing + AEO/SEO are the acquisition. The revenue review is the validation. SOC 2 is the enterprise unlock. The whole thing is a ~6-month roadmap from H0 start to a fully-loaded v2 product with marketing + acquisition + revenue validation.
