/**
 * v2 M3.5 Task #7 (2026-08-20) — GPS check-in source-read tests.
 *
 * Per M3.5-FIELD-OPS.md §1.5 + §3.1: before/after photos for proof-
 * of-work. This file locks in:
 *
 *   1. lib/realtime.ts — adds `crew_clock_in` + `crew_clock_out`
 *      to the RealtimeEventType union + the M3.5 §1.5 payload
 *      shape (timeEntryId + userId + userName + buildingId +
 *      buildingName + geofencePass + clockInAt for clock-in;
 *      timeEntryId + userId + userName + clockOutAt for clock-out).
 *   2. /api/crew/clock-in — the v0.x shape used `jobId`; the
 *      M3.5 shape uses the gps_required feature flag + the
 *      softOverrideToken field for the one-click override UX.
 *   3. /api/crew/clock-in/override — the dedicated override
 *      route (gps_required=false only; valid token + GPS outside
 *      the radius → commit with geofence_pass=0 + audit log).
 *   4. /api/crew/clock-out — publishes the crew_clock_out
 *      realtime event so the dispatch board can refresh the
 *      GPS badge.
 *   5. /api/buildings/:id PATCH — accepts geofenceRadiusM (0 =
 *      disabled, 50-1000 = enabled, validated by the route's
 *      validator).
 *   6. /api/buildings POST — same geofenceRadiusM support on
 *      create (defaults to 200m per §1.5 Q3).
 *   7. The dispatch board — the entry card renders the GPS
 *      badge (🟢/🟡/🔴 based on geofence_pass).
 *   8. The crew app — shows the "Clock in anyway?" button on
 *      soft warnings (when gps_required=false).
 *   9. Migration — no schema change (geofence_radius_m + clock
 *      in/out fields are pre-existing). The change is to the
 *      /api routes + the realtime event types + the JS badge
 *      rendering.
 *
 * Lock-in tests below are SHAPE tests (string-against-file) so
 * the suite catches refactors that silently change the public
 * surface. The actual GPS distance computation is exercised
 * via lib/geo.test.ts (pre-existing).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const CREW_TS = readFileSync(join(__dirname, '..', 'routes', 'crew.ts'), 'utf8');
const BUILDINGS_TS = readFileSync(join(__dirname, '..', 'routes', 'buildings.ts'), 'utf8');
const REALTIME_TS = readFileSync(join(__dirname, '..', 'lib', 'realtime.ts'), 'utf8');
const REALTIME_CLIENT_TS = readFileSync(join(__dirname, '..', 'lib', 'realtime-client.ts'), 'utf8');
const APP_SCHEDULE_TS = readFileSync(join(__dirname, '..', 'routes', 'app-schedule.ts'), 'utf8');
const APP_CREW_TS = readFileSync(join(__dirname, '..', 'routes', 'app-crew.ts'), 'utf8');
const SCHEMA_TS = readFileSync(join(__dirname, '..', 'db', 'schema.ts'), 'utf8');

describe('M3.5 §1.5 Task #7 — geofence_radius_m on buildings CRUD', () => {
  it('the schema declares buildings.geofenceRadiusM (default 200m, NOT NULL)', () => {
    expect(SCHEMA_TS).toMatch(
      /geofenceRadiusM:\s*integer\(['"]geofence_radius_m['"]\)\.notNull\(\)\.default\(200\)/
    );
  });

  it('POST /api/buildings accepts geofenceRadiusM (default 200)', () => {
    expect(BUILDINGS_TS).toMatch(/geofenceRadiusM\?: number/);
    expect(BUILDINGS_TS).toMatch(/geofenceRadiusM:\s*body\.geofenceRadiusM\s*\?\?\s*200/);
  });

  it('PATCH /api/buildings/:id accepts geofenceRadiusM', () => {
    expect(BUILDINGS_TS).toMatch(
      /if\s*\(body\.geofenceRadiusM\s*!==\s*undefined\)\s*updates\.geofenceRadiusM\s*=\s*body\.geofenceRadiusM/
    );
  });

  it('the validator rejects geofenceRadiusM < 50 or > 1000 (with 0 = disabled)', () => {
    // The exact line may wrap across multiple lines; use [\s\S]
    // so we match the pattern flexibly.
    expect(BUILDINGS_TS).toMatch(
      /geofenceRadiusM[\s\S]{0,40}?\s*!==\s*0[\s\S]{0,80}?<\s*50[\s\S]{0,40}?>\s*1000/
    );
    expect(BUILDINGS_TS).toMatch(/'geofenceRadiusM must be 0 \(disabled\) or between 50 and 1000 meters'/);
  });
});

describe('M3.5 §1.5 Task #7 — /api/crew/clock-in geofence + soft-override', () => {
  it('the clock-in handler reads the org.features.gps_required flag', () => {
    expect(CREW_TS).toMatch(/getOrgFeatures\(db, org\.id\)/);
    expect(CREW_TS).toMatch(/features\.gps_required\s*===\s*true/);
  });

  it('the clock-in handler returns 422 + softOverrideToken when geofence fails + gps_required=false', () => {
    // The 422 response shape: { error: 'geofence_soft_warning', message,
    // distanceM, radiusM, buildingName, gpsRequired, softOverrideToken }.
    expect(CREW_TS).toMatch(/error:\s*gpsRequired\s*\?\s*'outside_geofence'\s*:\s*'geofence_soft_warning'/);
    expect(CREW_TS).toMatch(/softOverrideToken:\s*gpsRequired\s*\?\s*null\s*:\s*softOverrideToken/);
  });

  it('the soft-override token format is orgId:newId:buildingId:distanceM', () => {
    // The token binds the override to (org + building + distance).
    // The id is regenerated on each request — the route doesn't
    // compare the id; it compares org + building + distance.
    expect(CREW_TS).toMatch(/const softOverrideToken\s*=\s*`\$\{org\.id\}:\$\{newId\}:\$\{buildingId\s*\?\?\s*''\}:\$\{distanceM\}`/);
  });

  it('gps_required=true + geofence fail returns hard 422 (no overrideToken)', () => {
    // The §1.5 spec — gps_required=true hard-blocks. The route
    // returns 422 without the softOverrideToken (so the crew app
    // shows the "move closer" error, not the "Clock in anyway?"
    // button). The office must use /api/crew/force-clock-in.
    expect(CREW_TS).toMatch(/softOverrideToken:\s*gpsRequired\s*\?\s*null\s*:\s*softOverrideToken/);
  });

  it('the clock-in handler publishes a crew_clock_in realtime event on success', () => {
    expect(CREW_TS).toMatch(/type:\s*'crew_clock_in'/);
    expect(CREW_TS).toMatch(/timeEntryId:\s*id/);
    expect(CREW_TS).toMatch(/geofencePass/);
    expect(CREW_TS).toMatch(/clockInAt:\s*now\.getTime\(\)/);
  });
});

describe('M3.5 §1.5 Task #7 — /api/crew/clock-in/override (dedicated route)', () => {
  it('registers POST /clock-in/override', () => {
    expect(CREW_TS).toMatch(/crew\.post\(['"]\/clock-in\/override['"]/);
  });

  it('validates the body: token (string), lat (number), lng (number), buildingId? (string)', () => {
    expect(CREW_TS).toMatch(/type:\s*['"]OverrideBody['"]|token\?:\s*unknown|buildingId\?:\s*unknown/);
  });

  it('re-runs the geofence check on retry (current GPS may differ from the first call)', () => {
    expect(CREW_TS).toMatch(/const geo\s*=\s*await runGeofenceCheck\(db,\s*org\.id,\s*buildingId,\s*body\.lat,\s*body\.lng\)/);
  });

  it('rejects mismatched tokens (cross-org escalation guard) with 401', () => {
    expect(CREW_TS).toMatch(/error:\s*'invalid_override_token'/);
    // Hono's c.json(body, status) — the literal 401 may be on
    // its own line; match flexibly.
    expect(CREW_TS).toMatch(/c\.json\([\s\S]{0,400}?,\s*401/);
  });

  it('commits with geofence_pass=0 when the token matches + geofence fails', () => {
    expect(CREW_TS).toMatch(/geofencePass:\s*0,\s*\/\/\s*overridden/);
  });

  it('writes a crew_clock_in_soft_override audit log row', () => {
    expect(CREW_TS).toMatch(/action:\s*'crew_clock_in_soft_override'/);
    expect(CREW_TS).toMatch(/targetType:\s*'time_entry'/);
    expect(CREW_TS).toMatch(/source:\s*'crew_clock_in_soft_override'/);
  });

  it('publishes a crew_clock_in realtime event after the override commits', () => {
    // The override path emits the same crew_clock_in event so
    // the dispatch board's badge updates.
    expect(CREW_TS).toMatch(/type:\s*'crew_clock_in'/);
  });
});

describe('M3.5 §1.5 Task #7 — /api/crew/clock-out publishes crew_clock_out', () => {
  it('the clock-out handler publishes crew_clock_out (not bid_created)', () => {
    // The pre-M3.5 code used 'bid_created' as the closest signal;
    // M3.5 §1.5 replaces this with the dedicated crew_clock_out
    // event so the dispatch board can flip its GPS badge.
    expect(CREW_TS).toMatch(/type:\s*'crew_clock_out'/);
  });

  it('the payload carries timeEntryId, userId, userName, clockOutAt', () => {
    expect(CREW_TS).toMatch(/payload:\s*\{\s*timeEntryId:\s*open\.id/);
  });
});

describe('M3.5 §1.5 Task #7 — RealtimeEventType union (lib/realtime.ts)', () => {
  it('declares crew_clock_in in the union', () => {
    expect(REALTIME_TS).toMatch(/\| 'crew_clock_in'/);
  });

  it('declares crew_clock_out in the union', () => {
    expect(REALTIME_TS).toMatch(/\| 'crew_clock_out'/);
  });

  it('the crew_clock_in payload shape (timeEntryId + userId + userName + buildingId + buildingName + geofencePass + clockInAt)', () => {
    expect(REALTIME_TS).toMatch(
      /crew_clock_in:\s*\{\s*timeEntryId:\s*string;\s*userId:\s*string;\s*userName:\s*string;\s*buildingId:\s*string\s*\|\s*null;\s*buildingName:\s*string\s*\|\s*null;\s*geofencePass:\s*number\s*\|\s*null;\s*clockInAt:\s*number;?\s*\}/
    );
  });

  it('the crew_clock_out payload shape (timeEntryId + userId + userName + clockOutAt)', () => {
    expect(REALTIME_TS).toMatch(
      /crew_clock_out:\s*\{\s*timeEntryId:\s*string;\s*userId:\s*string;\s*userName:\s*string;\s*clockOutAt:\s*number;?\s*\}/
    );
  });
});

describe('M3.5 §1.5 Task #7 — dispatch page GPS badge (lib/realtime-client.ts)', () => {
  it('subscribes to crew_clock_in', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/ev\.type === 'crew_clock_in'/);
  });

  it('subscribes to crew_clock_out', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/ev\.type === 'crew_clock_out'/);
  });

  it('updates the badge state via setClockBadge on the realtime event', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/setClockBadge\(ev\.payload,\s*['"]in['"]\)/);
    expect(REALTIME_CLIENT_TS).toMatch(/setClockBadge\(ev\.payload,\s*['"]out['"]\)/);
  });
});

describe('M3.5 §1.5 Task #7 — dispatch board entry card GPS badge (app-schedule.ts)', () => {
  it('the entry card renders a data-clock-badge-for attribute (per-card)', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-clock-badge-for="\$\{escapeAttr\(e\.id\)\}"/);
  });

  it('the GPS badge CSS classes: default (green) + soft (yellow) + denied (red)', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-clock-badge\s*\{/);
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-clock-badge\.soft\s*\{/);
    expect(APP_SCHEDULE_TS).toMatch(/\.entry-clock-badge\.denied\s*\{/);
  });

  it('the badge color is keyed on geofencePass: 1 = green, 0 = soft, null = denied', () => {
    expect(APP_SCHEDULE_TS).toMatch(
      /clockInByUserMap\.get\(e\.crewUserId\)\?\.geofencePass\s*===\s*1\s*\?\s*''/
    );
    expect(APP_SCHEDULE_TS).toMatch(
      /clockInByUserMap\.get\(e\.crewUserId\)\?\.geofencePass\s*===\s*0\s*\?\s*' soft'/
    );
    expect(APP_SCHEDULE_TS).toMatch(/' denied'/);
  });

  it('the GET handler pre-loads the latest open time_entry per crew user', () => {
    expect(APP_SCHEDULE_TS).toMatch(/clockedInByUser:\s*Array\.from\(clockedInByUser\.entries\(\)\)/);
  });
});

describe('M3.5 §1.5 Task #7 — crew app soft-override UX (app-crew.ts)', () => {
  it('the crew app shows the "Clock in anyway?" button on soft warnings', () => {
    expect(APP_CREW_TS).toMatch(/data\.softOverrideToken/);
    expect(APP_CREW_TS).toMatch(/Clock in anyway\?/);
    expect(APP_CREW_TS).toMatch(/function showOverrideToast/);
  });

  it('the soft-override retry calls the dedicated /clock-in/override endpoint (not /clock-in)', () => {
    // The v0.x + my first attempt both PUT the override token on
    // /clock-in via X-Override-Geofence header. The M3.5 §1.5
    // implementation uses a dedicated route so the override
    // path is auditable + doesn't pollute the main clock-in path.
    expect(APP_CREW_TS).toMatch(/fetch\(['"]\/api\/crew\/clock-in\/override['"]/);
    expect(APP_CREW_TS).toMatch(/token:\s*data\.softOverrideToken/);
  });

  it('gps_required=true errors are NOT shown as "Clock in anyway?" (hard block)', () => {
    expect(APP_CREW_TS).toMatch(/if\s*\(data\.gpsRequired\)/);
    expect(APP_CREW_TS).toMatch(/Get closer and try again\./);
  });
});
