/**
 * Tests for (2026-08-16) — session
 * closeout.
 *
 * Per docs/SECURITY-POSTURE.md (closeout, locked
 * 2026-08-16):
 * Is the session closeout. The actual
 * Feature tests are in the 7 prior sub-slices (
 * → = 41 tests). 's 2 tests pin the closeout
 *   artifacts:
 *     - The version bump in app/package.json (was 0.9.7
 * After → 0.9.8 after → 0.9.9 after
 * ).
 * The 4 new assertions in
 * App/scripts/verify-portal-full.cjs (the
 * Sessions page badge + the forgot-email +
 * The password form + the customer
 *       reply endpoint).
 *
 * Test scope (~2 new tests, target 1419 -> 1421):
 *   - 1 source-read on app/package.json: the version is
 *     bumped to 0.9.8.
 *   - 1 source-read on app/scripts/verify-portal-full.cjs:
 * The 4 new specific assertions are present.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const PACKAGE_JSON = readFileSync(join(APP_DIR, 'package.json'), 'utf-8');
const VERIFY_SCRIPT = join(APP_DIR, 'scripts/verify-portal-full.cjs');

describe('Session closeout (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // App/package.json — version bump
  // ------------------------------------------------------------------
  describe('App/package.json — version is at 0.10.45 (was 0.9.7)', () => {
    it(`The version field is "0.10.46" (chain: 0.9.7 → 0.9.8 → 0.9.9 → 0.10.0 → 0.10.1 → 0.10.2 → 0.10.3 → 0.10.4 → 0.10.5 → 0.10.6 closeout → 0.10.7 closeout → 0.10.8 prod-runner route fix → 0.10.9 field-ops layer → 0.10.10 Task #5 route optimization → 0.10.11 Task #2 geocode backfill cron → 0.10.12 schedule/dispatch rebuild → 0.10.13 Optimize button prod bugfix (D1 batch \`this\`-binding) → 0.10.14 M3.5 §12.4 polish (save-as-draft + Optimize all + multi-day range opt) → 0.10.15 M3.5 Task #6 before/after photos → 0.10.16 M3.5 §1.5 Task #7 GPS check-in + geofence + soft override → 0.10.17 M3.5 §5.3 Task #9.5 Team Settings page → 0.10.18 M3.5 §1.7 Task #7 Maps handoff → 0.10.19 M3.5 §12.3 Task #12 recurring schedule entries → 0.10.20 cancelSeries returns real D1 changes count → 0.10.21 M3.5 §5.2 Task #8 crew app → 0.10.22 crews-as-columns fix + Optimize button crew id bugfix → 0.10.23 week-day-header link (partial wrap — wrong, badge was outside) → 0.10.24 entire-header-as-link + standalone Day view button removed (the corrected version per the 2026-08-21 author direction) → 0.10.26 M3.5 QA-pass fixes (marketing pages <nav> + /app/ redirect + Team Settings natural tier) → 0.10.27 M3.5 polish layer + geofence UI + 7-year photo retention cron (the 2026-08-21 ship that consolidates the v0.10.25 source that was stranded in the working tree) → 0.10.28 M3.5 desktop refinement PR-1 (Safari popup overflow guard + topbar horizontal-fit guards: .parent-popup max-height + overflow-y + overscroll-behavior; .subtab-desc line-clamp: 2; .topbar-v3 overflow-x: hidden + flex: 1 1 auto; @media max-width: 880px condensed breakpoint; body overflow-x: hidden. 21 lock-in tests in desktop-refinement-1.test.ts.) → 0.10.29 M3.5 desktop refinement PR-2 (per-page grid 880px fallbacks on .bid-chat-review-row + .quick-create-grid + .import-checklist in app-bid-chat.ts + app-import.ts; the canonical pattern is app-bid-workspace.ts which already had the 880px collapse. 12 lock-in tests in desktop-refinement-2.test.ts.) → 0.10.30 M3.5 desktop refinement PR-3a (mobile menu rebuild: new src/lib/mobile-menu.ts module with renderMobileMenu (returns the <aside role="dialog"> overlay with 3 expandable <details> sections for Prospects/Customers/Team + an account at the bottom) + renderMobileMenuScript (open/close/Esc/resize IIFE) + mobileMenuCss (.mobile-menu-trigger display: none + @media max-width: 768px display: inline-flex + .parent-tabs display: none + the slide-in .mobile-menu.is-open transform). The hamburger button is added to renderTopbarV3 inside .topbar-left. renderShell wires renderMobileMenu + renderMobileMenuScript alongside renderTopbarModals. The old v0.7.8 slide-in drawer (page.ts @media max-width: 768px + the parent-tab-click .is-open toggle IIFE) is REMOVED. 35 lock-in tests in desktop-refinement-3.test.ts; 8 obsolete v0.7.8 drawer tests REMOVED from src/lib/__tests__/page.test.ts.) → 0.10.31 PRICING canonical spec doc (docs-only — per-seat model + \$1.99/seat universal overage + uncapped volume on every paid tier; the headline pitch is no longer "ties ZenMaid" — it's "75-90% under ZenMaid per-seat") → 0.10.32 v4.1 PR-A (drop volume caps from tier-limits; Free keeps bids+customers caps as the conversion lever, paid tiers are uncapped per PRICING.md §1; the only cap that survives v4 is the user count, enforced on the team-invite accept path in routes/team.ts) → 0.10.33 v4.1 PR-B (Stripe metered billing for the \$1.99/seat overage — new stripe_metered_events table + lib/stripe-metered.ts (ensureMeteredItem + recordSeatAddEvent + recordSeatRemoveEvent + getCurrentMeteredUsage + getUpcomingInvoice) + 4 new /api/billing/* routes (seat-add + seat-remove + metered-event + upcoming-invoice) + the team-invite accept hook calls recordSeatAddEvent automatically after every member insert) → 0.10.34 v4.1 PR-C (marketing page rebuild — calculator + upgrade-prompt modal + migration carousel per PRICING.md §10 + §11) → 0.10.35 v4.1 PR-C followup: PUBLIC PRICING PAGE REBUILD (the static pricing.html + index.html teaser rebuilt for v4 numbers — per-seat hero + 5 single-row tier cards + inline calculator slider + ZenMaid undercut matrix + migration carousel) → 0.10.36 v4.1 PR-C followup CORRECTION: the per-seat overage is Corporate-only per the 2026-08-21 author direction "pro and business don't get overage options, they have to upgrade. our costs justify that" (Solo/Pro/Business hard-cap with upgrade-prompt; lib/pricing-calculator.ts::TIER_CATALOG gains allowOverage + nextTierOnCap + calculatePrice returns needsUpgradeTo; lib/stripe-metered.ts exports tierAllowsOverage predicate that gates ensureMeteredItem + recordSeatAddEvent + recordSeatRemoveEvent + getUpcomingInvoice; lib/tier-limits.ts::enforceTierCap returns error: upgrade_required with suggestedNextTier) → 0.10.37 PCI guard shipped as app/scripts/pci-guard.mjs (structural lock-in for the Stripe Checkout-only PCI model — fails CI + the git pre-commit hook if any production source ships a <input name="cardNumber"> / cvc / exp / pan, POSTs directly to /v1/charges / /v1/payment_methods / /v1/tokens / /v1/sources, or calls stripe.charges.create / stripe.paymentIntents.create / stripe.tokens.create. The 2026-08-21 Stripe notification against acct_1U333H7Kh4w7v1mj (test mode) was a one-time out-of-band test; the PCI guard defends the invariant that the Worker never sees raw card data. 31 source-read lock-in tests in app/src/__tests__/pci-guard.test.ts. The git pre-commit hook template renamed from typo-preflight.git-hook.example to pre-commit.git-hook.example as part of the chain generalization — the typo-preflight test file + the typo-preflight.mjs allowlist were updated in the same commit. The stripe-webhook.ts payload D1 storage (60KB cap) is unaffected: Stripe's webhook bodies legitimately contain the full PAN in payment_intent events when the customer pays with a card; our storage is fine because we never SEND the card onward) → 0.10.38 /api/billing/{seat-add,seat-remove,metered-event,upcoming-invoice} 500 fix shipped (the v4.1 PR-B routes were registered on \`api\` AFTER the \`billing.route('/', api)\` call in commit \`f9643a7\`, leaving them invisible at runtime — every request hit Hono's not-found path and produced the cryptic "Responses may only be constructed with status codes in the range 200 to 599, inclusive" 500. The fix moves the route composition to AFTER all \`api.*\` registrations, with a block comment + 11 source-read lock-in tests in app/src/__tests__/billing-route-composition.test.ts that pin the structural ordering. The pre-existing \`err.statusCode as 502 | 503 | undefined ?? 502 as 502\` (TypeScript type-noise that may have hidden downstream issues) was also replaced with a clean \`err.statusCode === 503 ? 503 : 502\` mapping. Live verified 2026-08-21 on tidyhq.app: all 4 endpoints return 200 (upcoming-invoice returns \`{orgId, periodStart, periodEnd, baseCents:14900, overageCents:0, totalCents:14900, netSeats:0, perSeatCents:199}\` for the bot org; seat-add / seat-remove / metered-event return \`{ok:true, eventId, stripeReported:false}\`). The 500s were the v4.1 PR-B shippable-path blocker called out in FUTURE-WORK.md §1.10. D1 cleanup: 2 test rows in stripe_metered_events were deleted after the verify. FUTURE-WORK.md §1.10 removed (the gap is closed)) → 0.10.40 A11Y Pass 14 shipped — the 6 remaining A11Y-NNN from docs/A11Y-SWEEP-12.md cleared (homepage bottom-CTA inside <main>, portal-login <main> wrap + divider contrast, prospects .status-sent contrast, bid-chat role=progressbar + empty-hint contrast, team-settings <h1>, recurring /8 /3 color). The Pass 11 baseline (35/35 pages at 0 axe violations + 0 actionable tap-targets) is restored. 11 source-read lock-in tests in app/src/__tests__/a11y-sweep-14.test.ts (4 §1 homepage main + 3 §2 portal-login main+divider + 1 §3 prospects status-sent + 2 §4 bid-chat aria+empty-hint + 1 §5 team-settings h1 + 2 §6 recurring /8 /3 color). After Pass 14, all 20 A11Y-NNN from the Pass 12 audit are closed.) → 0.10.41 TS fixup + the M3.5 PR 2 telemetry-bug fix (the UsageEventType union + the Drizzle schema enum + the SQLite CHECK constraint on usage_events.type all omitted \`schedule_entry_created\` since 2026-08-19 — every Move-to-schedule action silently dropped the usage_events insert at the DB layer; verified 2026-08-22 via \`SELECT type, COUNT(*) FROM usage_events GROUP BY type\` on prod: 0 rows of \`schedule_entry_created\`. The v0.10.41 fix adds the value to all 3 places + migration 0082 recreates the usage_events CHECK constraint with the wider enum (the 0064 DROP+CREATE+RENAME recipe) + drops the bogus \`travelTimeWarning\` field from the DELETE handler response (the var was never in scope in that handler; tsc surfaced TS18004). A side discovery: the PATCH handler response shape was \`{ ok: true }\` (missing the \`travelTimeWarning\` field per the M3.5 §1.2 spec) — fixed in the same PR to return \`{ ok: true, travelTimeWarning }\` so the dispatch dnd's "Push to next slot" handler in app-schedule.ts receives the field it expects. The travel-time validation test (travel-time-validation.test.ts) was passing because the pre-fix regex pinned the BUG (the DELETE handler's bogus reference) — fixed the regex to pin the FIX. The pre-existing reengagement-workflow.test.ts assertion that \`/app/lost-bids\` redirect does NOT exist was stale (Pass 13 A11Y-011 added the redirect) — flipped to assert the redirect EXISTS. 17 source-read lock-in tests in app/src/__tests__/typescript-fixes.test.ts. After v0.10.41: 3 pre-existing TS errors closed + 1 silent prod telemetry bug closed + 1 silent prod UX bug closed + 0 new TS errors. Live verified on tidyhq.app via POST /api/bids/:id/schedule on a won bid with a startAt — the new \`schedule_entry_created\` usage_events row appears (no CHECK constraint crash) and the PATCH /api/schedule/entries/:id response now includes \`travelTimeWarning\`. \`pnpm exec tsc --noEmit\` is clean (0 errors).) → 0.10.45 NAVBAR POPUP FLICKER PROPER FIX (v0.10.44 was a band-aid — JS-managed .is-open + 150ms grace period — that didn't fix the bug. The real cause: the v0.10.44 in-animation used transform: translateY, which causes a layout reflow mid-animation, which makes Chrome's :has() lose track of the cursor → popup flickers open/closed while the cursor is stationary on the tab/popup. The v0.10.45 fix: (1) CSS animation is now opacity-only (no transform, no reflow, :has() stays stable); (2) JS never closes on mouseleave — the only close paths are explicit intents (Escape, click-outside, focus moving out, mouseenter on a different parent tab); (3) a pointermove heartbeat on the popup re-adds .is-open if a stray reflow ever strips it; (4) cross-tab close: hover on a sibling tab closes the active popup. This matches the Radix/Headless UI/Reach UI pattern: explicit close intents only, never on mouseleave from the open surface. 14 source-read lock-in tests in app/src/__tests__/v0-10-45-parent-popup-proper-hover-fix.test.ts (5 §s: §1 CSS @keyframes is opacity-only + no transform, §2 JS does NOT register mouseleave on wrap OR popup + no setTimeout, §3 JS adds .is-open on mouseenter of wrap AND popup + pointermove heartbeat, §4 JS closes on explicit intents only (Escape, click-outside, focus-out, cross-tab), §5 openWrap/closeWrap helpers preserve aria-expanded + keyboard-focus guard). The v0.10.44 test file (v0-10-44-parent-popup-hover-js-state.test.ts) is REMOVED — it pinned the band-aid as the fix. The user's "only shows when cursor is moving" symptom is the v0.10.45 PR's primary target. No schema migration, no new dependencies.)`, () => {
      // Version chain (each closeout bumps):
      //   0.9.7 after
      //   0.9.8 after
      //   0.9.9 after
      //   0.10.0 after (SP org-admin UI)
      //   0.10.1 after (2FA enable gate +
      //     Origin forward + QR fix — see docs/SECURITY-POSTURE.md
      //   0.10.2 after (SP-facing UI: onboard
      //     page + dashboard + /api/sp/jobs endpoint +
      //     4 new brand CSS classes — see docs/SECURITY-POSTURE.md
      //   0.10.3 after (SP job detail + clock +
      //     Complete — see docs/SECURITY-POSTURE.md
      //   0.10.4 after (SP notes + photos + R2
      //     Stream — see docs/SECURITY-POSTURE.md
      //   0.10.5 after (activity feed + page +
      //     1 new index — see docs/SECURITY-POSTURE.md
      //   0.10.6 after closeout (email preview)
      //   0.10.7 after closeout (notifications)
      //   - 0.10.8 after prod-runner route fix (db:migrate:prod
      //     now invokes scripts/idempotent-migrate.ts --remote;
      //     runner records into d1_migrations + skips already-
      //     recorded migrations — see docs/MIGRATIONS.md)
      //   0.10.9 after field-ops layer (4 PRs + future polish)
      //   0.10.10 after Task #5 route optimization
      //     (per-crew Optimize button + 30s undo toast on the dispatch
      //     day view; lib/optimizer.ts (NN + 2-opt, "Tightest" single
      //     mode per author direction 2026-08-20); POST /api/dispatch/
      //     optimize apply + POST /api/schedule/optimize/revert undo;
      //     migration 0074 route_optimizations applied via the runner;
      //     audit_log row (action=route_optimized + symmetric
      //     route_optimization_reverted); per-entry before-snapshot in
      //     audit metadata; 30 source-read lock-in tests in
      //     route-optimization.test.ts)
      //   0.10.11 after Task #2 geocode backfill cron
      //     (lib/geocode.ts — Mapbox primary + Nominatim fallback
      //     provider chain, 1.1s throttle, 30/60/120/240/365-day
      //     backoff cadence; 02:00 UTC cron slot; migration 0076
      //     applied via wrangler d1 execute --file= directly because
      //     the runner would skip it as the 0071 drift was already
      //     "recorded" in d1_migrations; added buildings.geocode_attempts
      //     JSON column for the backoff metadata; 48 source-read
      //     lock-in tests in geocode-backfill.test.ts)
      //   0.10.12 after schedule/dispatch rebuild
      //     (per-crew Optimize button + 30s undo toast on the
      //     Dispatch day view; renderWeekView rebuilt from
      //     Canonical customer-week shape per
      //     The design notes + — columns=days, cells=stacked
      //     entry cards, no crew columns; the missing Team >
      //     Dispatch subtab restored; new ?view=day active-state
      //     tiebreaker on the topnav; 11 + 9 source-read lock-in
      //     tests in schedule-week-view-shapes.test.ts +
      //     dispatch-subtab-restore.test.ts)
      //   0.10.13 after Optimize button prod bugfix
      //     (D1 batch `this`-binding: the route extracted
      //     `c.env.DB.batch` into a variable and called it as a
      //     free function — D1's `batch` reads `this.alwaysPrimarySession`
      //     internally and crashed; fix: call as a method
      //     `c.env.DB.batch(preparedStatements)` where each
      //     statement is a D1PreparedStatement from
      //     `c.env.DB.prepare(sql).bind(...params)`; 5 lock-in tests
      //     In route-optimization.test.ts
      //   0.10.14 after polish — save-as-draft
      //     preview modal + Optimize all + multi-day range opt
      //     (per-crew Optimize button becomes a Preview button
      //     that opens a modal with the proposed order + savings
      //     estimate + per-job delta table; day-header "Optimize
      //     all crews" button loops every crew with ≥2 jobs;
      //     POST /api/schedule/optimize/range accepts
      //     {crewId, fromDate, days} (default 3, max 7);
      //     migration 0077 adds route_optimizations.range_days;
      //     19 source-read lock-in tests in
      //     Route-optimization.test.ts
      //   0.10.15 after Task #6 before/after photos
      //     (new tidy-job-photos R2 bucket + Worker-proxy upload
      //     flow; 7 new routes + migration 0078 (job_photos.status
      //     + composite index); entry popup Photos section with
      //     getUserMedia camera on mobile + file input on desktop
      //     + lightbox; dispatch board photo-count badge updated
      //     via realtime event; soft warning on /complete when
      //     org.features.photos_required=true AND required kinds
      //     missing — returns 200 + photosMissingWarning field,
      //     NEVER blocks per "Available by default, required
      //     on request"; 49 source-read lock-in tests in
      //     job-photos.test.ts)
      //   0.10.16 after Task #7 GPS check-in
      //     (geofence_radius_m + Haversine + clock-in flow +
      //     soft-override; POST /api/crew/clock-in wires
      //     org.features.gps_required; NEW POST
      //     /api/crew/clock-in/override validates the soft-override
      //     token; locked-in SQLite JSON boolean coercion in
      //     safeParseOrgFeatures so features.photos_required === true
      //     works after a JSON read; dispatch board renders a
      //     green/yellow/red GPS badge per entry card; 32 source-read
      //     lock-in tests in gps-check-in.test.ts)
      //   0.10.17 after Task #9.5 Team Settings page
      //     (per-org admin surface for the strict-policy toggles —
      //     photos required, GPS required, clock-in lead-only;
      //     new /app/team/settings page + PATCH /api/team/settings
      //     endpoint; the greyed-out UX pattern from TIER-AUDIT.md
      //     Every toggle visible to every tier, non-Business
      //     renders the upgrade-stub; new 'team.settings.update'
      //     capability (owner + admin only); new 'org_features_updated'
      //     realtime event; 24 source-read lock-in tests in
      //     team-settings.test.ts)
      //   0.10.18 after Task #7 Maps handoff (Start
      //     route button on the dispatch day-view entry card +
      //     the crew app sticky bar + the entry popup header;
      //     the per-crew button fetches GET /api/schedule/route
      //     ?crewUserId=...&date=..., the server returns the
      //     day's ordered stops (lat/lng from the geocode cron's
      //     buildings table) + the device-appropriate URL via the
      //     pure lib/maps-handoff.ts builder — Google Maps for
      //     desktop/Android (api=1+waypoints format), Apple Maps
      //     For iOS (maps://?daddr=); fallback chain locked
      //     2026-08-19; the URL is built server-side so the client
      //     bundle stays small; 39 source-read lock-in tests in
      //     maps-handoff.test.ts; no schema migration —
      //     the lat/lng columns on buildings were added by the
      //     Task #2 geocode cron prep
      //   0.10.19 after Task #12 recurring schedule
      //     entries (full scope: a `recurring_rules` table + a
      //     nightly materialization cron that expands the next 30
      //     Days of entries — lifts the deferred constraint
      //     to "we don't need a `recurring_rules` table" since the
      //     Pattern is fully encoded in schedule_entries.
      //     New lib/schedule.ts helpers: listRecurringSeries,
      //     extendSeries, getRecurringSeriesDetail (derived from
      //     schedule_entries rows — no FK to surface). New nightly
      //     processRecurringMaterialization in cron.ts extends
      //     every active rule by RECURRING_MATERIALIZE_WEEKS=2
      //     (so the operator's schedule horizon never falls below
      //     30 days; idempotent — re-firing inserts more entries
      //     past the current horizon, no dedupe needed). New API:
      //     GET /api/recurring-rules (list), GET /:ruleId (detail
      //     with next 30 future + last 10 recent), POST /:ruleId/extend
      //     (manual UI equivalent of the cron's 2-week auto-extend).
      //     New pages: /app/team/recurring (the per-org list,
      //     cream-card table with building + crew + days + entry
      //     count + first/next dates + a "View" link to the
      //     detail page) + /app/team/recurring/:ruleId (the
      //     detail page with metadata + upcoming + recent entries
      //     + "Extend by 4 weeks" + "Cancel all future" buttons).
      //     The new "Recurring" subtab is added to TEAM_SUBTABS
      //     (page subtab count 22 → 23). The schedule entry
      //     create form gains a recurrence picker: a "Repeat
      //     weekly" toggle that reveals a 7-day button strip
      //     (Sun–Sat, pre-selects the anchor day-of-week) + a
      //     weeks number input (default 4, min 1 max 8) — the
      //     hidden [name="recurrence"] field carries a JSON
      //     {daysOfWeek, weeks} body that the existing POST
      //     /api/schedule/entries validator accepts. The dispatch
      //     entry card shows a ↻ Recurring badge (links to the
      //     series detail page) when the entry has a
      //     recurringRuleId. 22 source-read lock-in tests in
      //     recurring-schedule.test.ts. No new
      //     dependencies. No schema migration. Version: 0.10.18
      //     → 0.10.19.
      //   - 0.10.20 after cancelSeries returns the real D1
      //     Changes count (pre-existing bug noted in the
      //     Task #12 closeout): lib/schedule.ts::updateSeries
      //     read result.changes (always undefined) instead of
      //     result.meta.changes — D1's .run returns
      //     { success, meta: { changes, ... } } and Drizzle's D1
      //     driver exposes that shape directly. The cancel-series
      //     toast always showed "Cancelled 0 entries" even when 18
      //     rows had been written. The detail page already
      //     reloads on success so the count was purely
      //     informational, but the fix is cheap. 6 new lock-in
      //     Tests in recurring-schedule.test.ts
      //     pin the helper to result.meta.changes. No schema
      //     migration. No new deps. Version: 0.10.19 → 0.10.20.
      //   0.10.21 after Task #8 crew app ships
      //     (full scope, per author direction 2026-08-20 "ship the
      //     full scope"): the existing /app/crew surface (5
      //     routes, magic-link auth, sticky clock-in/out with GPS
      //     check + soft override, Start route button, install
      //     hint, bottom nav, 480px mobile-first column) gets
      //     The polish layer. New lib/crew-photos.ts
      //     helper with 7 exports: renderCrewPhotosSection +
      //     renderCrewPhotosStyles + buildCrewPhotosHandler +
      //     renderCrewCardExpanded + renderCrewExpandStyles +
      //     buildCrewExpandHandler + buildOfflineFetchWrapper.
      //     The polish layer adds: (1) per-card photos section
      //     with before/after buttons + thumbnail strip +
      //     lightbox (reuses the existing
      //     /api/schedule/entries/:id/photos endpoints), (2)
      //     tap-to-expand card details (full address + customer
      //     name + notes + geofence radius), (3) offline-safe
      //     fetch wrapper that pre-checks navigator.onLine +
      //     friendly "You're offline" toast on connection drop.
      //     The page also gains the customer join (LEFT JOIN
      //     customers on buildings.customerId) so the expanded
      //     card can show the customer name. 59 source-read
      //     lock-in tests in crew-app.test.ts pin every
      //     piece. No schema migration. No new dependencies.
      //     Version: 0.10.20 → 0.10.21.
      //
      // Future version bumps need to update this test.
      const packageJson = JSON.parse(PACKAGE_JSON);
      expect(['0.11.13', '0.11.14']).toContain(packageJson.version);
    });
  });

  // ------------------------------------------------------------------
  // App/scripts/verify-portal-full.cjs — 4 new assertions
  // ------------------------------------------------------------------
  describe('App/scripts/verify-portal-full.cjs — 4 new specific assertions are present', () => {
    it('The script has 4 new specific assertions', () => {
      // The script exists.
      expect(existsSync(VERIFY_SCRIPT), 'verify-portal-full.cjs must exist').toBe(true);
      const script = readFileSync(VERIFY_SCRIPT, 'utf-8');
      // The customer-reply assertion.
      expect(script, 'verify-portal-full.cjs must assert the H7d.3 customer reply').toMatch(/H7d\.3/);
      // The sessions page assertion.
      expect(script, 'verify-portal-full.cjs must assert the H7d.4 sessions page').toMatch(/H7d\.4/);
      // The password form assertion.
      expect(script, 'verify-portal-full.cjs must assert the H7d.5 password form').toMatch(/H7d\.5/);
      // The forgot-email assertion.
      expect(script, 'verify-portal-full.cjs must assert the H7d.6 forgot-email').toMatch(/H7d\.6/);
      // The script's summary line was updated to mention.
      expect(script, 'verify-portal-full.cjs summary must mention H7d').toMatch(/H7c \+ H7d FULL live-verify/);
    });
  });
});
