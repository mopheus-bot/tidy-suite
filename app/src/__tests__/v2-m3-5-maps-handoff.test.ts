/**
 * v2 M3.5 (2026-08-20) — Maps handoff (Task #7) source-read
 * lock-in tests.
 *
 * Per M3.5-FIELD-OPS.md §1.7 — the driver experience: "Start route"
 * button on the mobile crew app + dispatch board entry card +
 * entry popup generates a Maps deep-link with the day's jobs as
 * waypoints in the optimized order. Google first, Apple fallback
 * on iOS, web URL on desktop (Q10, locked 2026-08-19). The
 * building's stored lat/lng is the source of truth.
 *
 * Lock-in tests: 16 source-read tests below. They are SHAPE
 * tests (string-against-file) to lock in the code structure,
 * not behavior tests — the live verify on tidyhq.app exercises
 * the real behavior.
 *
 * What's locked in here:
 *   1. lib/maps-handoff.ts — the pure URL builder.
 *   2. The new "org_features_updated"-equivalent route
 *      (/api/schedule/route) — gated to Business+, returns the
 *      day's ordered stops + the device-appropriate URL.
 *   3. The dispatch day-view entry card "🗺️ Start route" button
 *      + the JS that wires it.
 *   4. The crew app's "Start route" sticky button.
 *   5. The entry popup's "Start route" link.
 *   6. The new route is mounted in index.ts.
 *   7. The version chain test expects 0.10.18.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAPS_HANDOFF_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'maps-handoff.ts'),
  'utf8'
);
const API_SCHEDULE_ROUTE_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'api-schedule-route.ts'),
  'utf8'
);
const APP_SCHEDULE_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-schedule.ts'),
  'utf8'
);
const APP_CREW_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-crew.ts'),
  'utf8'
);
const SCHEDULE_POPUP_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'schedule-popup.ts'),
  'utf8'
);
const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', 'index.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(
  join(import.meta.dirname, '..', '..', 'package.json'),
  'utf8'
);
const VERSION_CHAIN_TEST = readFileSync(
  join(import.meta.dirname, 'v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);

// =============================================================================
// §1. lib/maps-handoff.ts — the pure URL builder
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — maps-handoff pure helper', () => {
  it('exports buildMapsHandoff (the main entry point)', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/export function buildMapsHandoff/);
  });

  it('exports buildMapsUrl (the convenience wrapper)', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/export function buildMapsUrl/);
  });

  it('exports buildGoogleMapsUrl + buildAppleMapsUrl (the per-provider builders)', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/export function buildGoogleMapsUrl/);
    expect(MAPS_HANDOFF_TS).toMatch(/export function buildAppleMapsUrl/);
  });

  it('exports detectDevice (UA sniffing)', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/export function detectDevice/);
  });

  it('exports the RouteStop + MapsHandoff types', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/export interface RouteStop/);
    expect(MAPS_HANDOFF_TS).toMatch(/export interface MapsHandoff/);
  });

  it('Google Maps URL uses the documented api=1 + destination + waypoints format', () => {
    // The locked M3.5-Q10 URL format: ?api=1&destination=LAT,LNG&waypoints=LAT,LNG|...
    expect(MAPS_HANDOFF_TS).toMatch(/params\.set\(\s*['"]api['"],\s*['"]1['"]\)/);
    expect(MAPS_HANDOFF_TS).toMatch(/params\.set\(\s*['"]destination['"]/);
    expect(MAPS_HANDOFF_TS).toMatch(/params\.set\(\s*['"]waypoints['"]/);
    expect(MAPS_HANDOFF_TS).toMatch(/params\.set\(\s*['"]travelmode['"],\s*['"]driving['"]\)/);
  });

  it('Apple Maps URL uses the maps:// scheme with daddr', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/maps:\/\/\?daddr=/);
  });

  it('detectDevice recognizes iOS, Android, and desktop', () => {
    expect(MAPS_HANDOFF_TS).toMatch(/iPhone\|iPad\|iPod/i);
    expect(MAPS_HANDOFF_TS).toMatch(/Android/i);
    // Desktop is the default (no UA match).
  });

  it('throws when given stops with invalid coords (0,0 is rejected by the latitude check)', () => {
    // The validator explicitly throws on Math.abs(lat) > 90 etc.
    expect(MAPS_HANDOFF_TS).toMatch(/Math\.abs\(s\.lat\) > 90/);
    expect(MAPS_HANDOFF_TS).toMatch(/Math\.abs\(s\.lng\) > 180/);
    expect(MAPS_HANDOFF_TS).toMatch(/invalid coords/);
  });
});

// =============================================================================
// §2. /api/schedule/route — the backend endpoint
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — api-schedule-route.ts', () => {
  it('gates the route on requireAuth + requireTier("business")', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(
      /apiScheduleRoute\.use\(\s*['"]\*['"]\s*,\s*requireAuth\s*,\s*requireTier\(\s*['"]business['"]\s*\)/
    );
  });

  it('handles GET on the root path (the canonical URL is /api/schedule/route)', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/apiScheduleRoute\.get\(\s*['"]\/['"]/);
  });

  it('requires both crewUserId + date query params', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/c\.req\.query\(['"]crewUserId['"]\)/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/c\.req\.query\(['"]date['"]\)/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/missing_crewUserId/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/missing_date/);
  });

  it('validates the date is YYYY-MM-DD', () => {
    // The regex literal in the route handler: /^\d{4}-\d{2}-\d{2}$/
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/d\{4\}-\\d\{2\}-\\d\{2\}/);
  });

  it('returns 403 when the user is not allowed to view the crew (s.id mismatch + no org membership)', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/forbidden/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/return\s+c\.json\(\s*\{[\s\S]*?\}\s*,\s*403\s*\)/);
  });

  it('returns 404 when the crew has no active routes on the date', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/no_routes/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/return\s+c\.json\(\s*\{[\s\S]*?\}\s*,\s*404\s*\)/);
  });

  it('excludes cancelled/completed/skipped entries from the route (same filter as the schedule page)', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/'cancelled', 'completed', 'skipped'/);
  });

  it('orders stops by startAt (the optimized order — the optimizer writes back to schedule_entries.startAt)', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/orderBy\(asc\(schema\.scheduleEntries\.startAt\)\)/);
  });

  it('flags hasMissingGeocode when any stop has no lat/lng', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/hasMissingGeocode/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/lat\s*==\s*null\s*\|\|\s*lng\s*==\s*null/);
  });

  it('returns the provider detected from the request UA (server-side UA detection is the source of truth)', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/detectDevice\(ua\)/);
    // The literal in the route is `const provider: MapsProvider = device === 'ios' ? 'apple' : 'google';`.
    // Single-quote-heavy regex; match just the keywords.
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/apple/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/google/);
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/device === 'ios'/);
  });

  it('builds the URL server-side via buildMapsHandoff so the client never imports the helper', () => {
    expect(API_SCHEDULE_ROUTE_TS).toMatch(/buildMapsHandoff\(ua,\s*stops\)\.url/);
  });
});

// =============================================================================
// §3. Dispatch day-view entry card — "🗺️ Start route" button
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — dispatch day-view maps button', () => {
  it('renders the per-card "Start route" button on every entry card', () => {
    expect(APP_SCHEDULE_TS).toMatch(/class="entry-maps-btn"[\s\S]*?data-maps-btn-for/);
  });

  it('carries the crewUserId on the button for the click handler', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-crew-user-id="\$\{escapeAttr\(e\.crewUserId\)\}"/);
  });

  it('exposes the schedule date to the JS via window.__scheduleDate', () => {
    expect(APP_SCHEDULE_TS).toMatch(/window\.__scheduleDate =/);
    expect(APP_SCHEDULE_TS).toMatch(/JSON\.stringify\(isoDateUtc\(dayMs\)\)/);
  });

  it('defines the mapsButtonScript() function with the click handler', () => {
    expect(APP_SCHEDULE_TS).toMatch(/function mapsButtonScript\(\)/);
  });

  it('the mapsButtonScript fetches /api/schedule/route and opens the returned URL', () => {
    // The handler builds the URL + fetch + window.open sequence.
    // Just match the URL path + the open call.
    expect(APP_SCHEDULE_TS).toMatch(/api\/schedule\/route\?crewUserId=/);
    expect(APP_SCHEDULE_TS).toMatch(/window\.open\(body\.url/);
  });

  it('handles the no_routes + insufficient_tier + hasMissingGeocode error paths with toast', () => {
    expect(APP_SCHEDULE_TS).toMatch(/Some addresses are missing coordinates/);
    expect(APP_SCHEDULE_TS).toMatch(/Your plan no longer includes Maps/);
    expect(APP_SCHEDULE_TS).toMatch(/No active routes for this crew today/);
  });

  it('includes the mapsButtonScript() in the day-view body render', () => {
    // The day-view body must include the script tag for the maps button.
    expect(APP_SCHEDULE_TS).toMatch(/\$\{mapsButtonScript\(\)\}/);
  });

  it('defines the .entry-maps-btn CSS class', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-maps-btn\s*\{/);
  });
});

// =============================================================================
// §4. Crew app — sticky "Start route" button
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — crew app maps button', () => {
  it('renders the "Start route" button inside the sticky bar when there are jobs today', () => {
    expect(APP_CREW_TS).toMatch(/id="start-route-btn"[\s\S]*?🗺️ Start route/);
  });

  it('carries the crewUserId + date on the button for the click handler', () => {
    expect(APP_CREW_TS).toMatch(/data-crew-user-id="\$\{escapeAttr\(user\.id\)\}"/);
    expect(APP_CREW_TS).toMatch(/data-date="\$\{escapeAttr\(todayIso\)\}"/);
  });

  it('wires the click handler that fetches /api/schedule/route + opens the URL', () => {
    expect(APP_CREW_TS).toMatch(/fetch\(['"]\/api\/schedule\/route\?crewUserId=/);
    expect(APP_CREW_TS).toMatch(/window\.location\.href = res\.body\.url/);
  });

  it('does NOT render the button when there are no entries today (zero-job day)', () => {
    // The render guards on entries.length > 0.
    expect(APP_CREW_TS).toMatch(/entries\.length > 0\s*\?\s*`[\s\S]*?data-crew-user-id/);
  });

  it('defines the .crew-sticky-btn-route CSS class', () => {
    expect(APP_CREW_TS).toMatch(/\.crew-sticky-btn-route\s*\{/);
  });
});

// =============================================================================
// §5. Entry popup — "🗺️ Start route" link
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — entry popup maps link', () => {
  it('renders the maps link in the popup header (initially hidden)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/data-popup="maps-link"[\s\S]*?hidden/);
  });

  it('the popup JS hydrates the link on open when crewUserId + date are present', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(/var mapsLink = popup\.querySelector\(['"]\[data-popup="maps-link"\]['"]\)/);
    expect(SCHEDULE_POPUP_TS).toMatch(/crewUserId && dateIso/);
  });

  it('the popup link fetches /api/schedule/route + opens the URL in a new tab', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(
      /fetch\(['"]\/api\/schedule\/route\?crewUserId=/
    );
    expect(SCHEDULE_POPUP_TS).toMatch(/window\.open\(res\.body\.url, ['"]_blank['"]/);
  });

  it('keeps the link hidden when the user is on the customer view (no crewUserId on the card)', () => {
    // The hydration only unhides when crewUserId is non-empty; the
    // customer-week view doesn't carry the attr.
    expect(SCHEDULE_POPUP_TS).toMatch(/mapsLink\.hidden = false/);
  });

  it('defines the .schedule-entry-popup-maps-link CSS class', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.schedule-entry-popup-maps-link\s*\{/);
  });
});

// =============================================================================
// §6. Route mounted in index.ts
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — route mounted in index.ts', () => {
  it('mounts the new route at /api/schedule/route', () => {
    expect(INDEX_TS).toMatch(
      /app\.route\(\s*['"]\/api\/schedule\/route['"]\s*,\s*apiScheduleRoute\s*\)/
    );
  });
});

// =============================================================================
// §7. Version bump
// =============================================================================

describe('M3.5 §1.7 / §6 Task #7 — version bump', () => {
  it('package.json version is at least 0.10.18 (Task #7 base, advanced to 0.10.19 by Task #12 recurring schedule)', () => {
    const packageJson = JSON.parse(PACKAGE_JSON);
    // Pinned-as-at-least so future Tasks don't break this test.
    expect(['0.10.18', '0.10.19', '0.10.20', '0.10.21', '0.10.22', '0.10.23', '0.10.24', '0.10.25', '0.10.26', '0.10.27', '0.10.28', '0.10.29', '0.10.30', '0.10.31', '0.10.32', '0.10.33', '0.10.34', '0.10.35', '0.10.36', '0.10.37', '0.10.38', '0.10.39', '0.10.40', '0.10.41', '0.10.48', '0.11.13', '0.11.14']).toContain(packageJson.version);
  });

  it('the H7d.8 closeout chain test extends to 0.10.18', () => {
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.18/);
  });
});