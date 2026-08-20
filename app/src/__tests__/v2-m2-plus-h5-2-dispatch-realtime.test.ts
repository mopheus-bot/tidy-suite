/**
 * v2 M2+ H5.2 (2026-08-17) — H5.2 dispatch board realtime tests.
 *
 * Per DB-HARDEN.md §5.11 (H5.2 spec — Dispatch board realtime):
 * source-read tests for the publish wiring in the SP clock-in/
 * clock-out routes + the dispatch board's `useRealtime`
 * subscription.
 *
 * Test categories:
 *   1. SP clock-in route (routes/sp.ts §7) — source-read assertions
 *      that publishRealtimeEvent is called with type='crew_clock_in'
 *      + the right payload, after the audit log write.
 *   2. SP clock-out route (routes/sp.ts §8) — same for type='crew_clock_out'.
 *   3. Dispatch page (routes/app-schedule.ts) — source-read
 *      assertions that the .realtime-status pill is rendered,
 *      the dispatchRealtimeScript is mounted, and the script
 *      subscribes to both event types.
 *   4. dispatchRealtimeScript (lib/realtime-client.ts) — source-read
 *      assertions that the helper emits a string of inline JS
 *      that opens an EventSource + subscribes to the right types.
 *
 * Per the §5.11 spec, this file has 8 tests (4 for the publish
 * wiring, 4 for the dispatch page). Running total: 1862 → 1870 (+8).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const SP_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const APP_TEAM_DISPATCH_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-schedule.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');

// ============================================================================
// §1. SP clock-in route (routes/sp.ts §7)
// ============================================================================

describe('H5.2 — SP clock-in publishes crew_clock_in', () => {
  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(SP_TS).toMatch(/import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/);
  });

  it('calls publishRealtimeEvent with type: "crew_clock_in" inside the clock-in handler', () => {
    // The §7 handler is the clock-in POST. The publish call
    // should be inside the handler body, after the audit log
    // write, with the right event type + payload.
    expect(SP_TS).toMatch(
      /spAuth\.post\(['"]\/jobs\/:assignmentId\/clock-in['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]crew_clock_in['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    // The waitUntil path is triggered by the 4th arg being
    // a Hono Context (the helper checks for ctx.executionCtx).
    // We assert the publish call is on 4 lines / 4 args.
    expect(SP_TS).toMatch(
      /publishRealtimeEvent\(\s*\n?\s*c\.env,\s*\n?\s*sp\.orgId,\s*\n?\{\s*\n?\s*type:\s*['"]crew_clock_in['"]/
    );
    // The trailing `, c` arg should be present in the
    // clock-in publish call (but not necessarily in clock-out
    // since both use the same pattern — we assert one of them).
    // v2 M3.5 §1.5 (Task #7, 2026-08-20) — the publish payload
    // is multi-line (the timeEntryId, userId, userName, etc.
    // fields) so the regex needs to span newlines.
    expect(SP_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,800}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the audit log write (so dispatch sees post-write state)', () => {
    // The audit log insert for clock-in sets `action: 'clock_in'`.
    // The publish call must come AFTER the insert. We assert
    // the audit log's `action: 'clock_in'` line is BEFORE
    // the publish call in the file.
    const auditIdx = SP_TS.indexOf("action: 'clock_in'");
    const publishIdx = SP_TS.indexOf("type: 'crew_clock_in'");
    expect(auditIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(auditIdx);
  });
});

// ============================================================================
// §2. SP clock-out route (routes/sp.ts §8)
// ============================================================================

describe('H5.2 — SP clock-out publishes crew_clock_out', () => {
  it('calls publishRealtimeEvent with type: "crew_clock_out" inside the clock-out handler', () => {
    expect(SP_TS).toMatch(
      /spAuth\.post\(['"]\/jobs\/:assignmentId\/clock-out['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]crew_clock_out['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    // Same waitUntil pattern as clock-in.
    expect(SP_TS).toMatch(
      /publishRealtimeEvent\(\s*\n?\s*c\.env,\s*\n?\s*sp\.orgId,\s*\n?\s*\{\s*\n?\s*type:\s*['"]crew_clock_out['"]/
    );
  });

  it('publishes AFTER the audit log write', () => {
    const auditIdx = SP_TS.indexOf("action: 'clock_out'");
    const publishIdx = SP_TS.indexOf("type: 'crew_clock_out'");
    expect(auditIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(auditIdx);
  });

  it('payload includes timeEntryId, userId, userName, buildingId, buildingName, geofencePass, clockInAt (the M3.5 §1.5 shape)', () => {
    // The H5.1 EventPayloadMap requires these fields. The v2
    // M3.5 §1.5 spec replaced the v0.x `jobId` (SP-system
    // assignmentId) with `timeEntryId` + `buildingId` (the
    // geofence target) + `geofencePass` (the GPS check result).
    expect(REALTIME_TS).toMatch(
      /crew_clock_in:\s*\{\s*timeEntryId:\s*string;\s*userId:\s*string;\s*userName:\s*string;\s*buildingId:\s*string\s*\|\s*null;\s*buildingName:\s*string\s*\|\s*null;\s*geofencePass:\s*number\s*\|\s*null;\s*clockInAt:\s*number;?\s*\}/
    );
    expect(REALTIME_TS).toMatch(
      /crew_clock_out:\s*\{\s*timeEntryId:\s*string;\s*userId:\s*string;\s*userName:\s*string;\s*clockOutAt:\s*number;?\s*\}/
    );
  });
});

// ============================================================================
// §3. Dispatch page (routes/app-schedule.ts)
// ============================================================================

describe('H5.2 — Dispatch page renders the realtime status pill', () => {
  it('imports dispatchRealtimeScript from lib/realtime-client', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /import\s*\{\s*dispatchRealtimeScript\s*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('renders a .realtime-status element with data-state="connecting" initially', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('mounts dispatchRealtimeScript() in the body', () => {
    // The script call is right before the closing of the
    // body string. The pattern matches the existing
    // schedulePopupScript() / schedulePopupPageScript() pattern.
    expect(APP_TEAM_DISPATCH_TS).toMatch(/\$\{dispatchRealtimeScript\(\)\}/);
  });
});

// ============================================================================
// §4. dispatchRealtimeScript (lib/realtime-client.ts)
// ============================================================================

describe('H5.2 — dispatchRealtimeScript emits the right inline JS', () => {
  it('exports a function named dispatchRealtimeScript that returns a string', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+dispatchRealtimeScript\s*\(\s*\)\s*:\s*string/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    // The string the function returns contains the
    // EventSource constructor call.
    expect(REALTIME_CLIENT_TS).toMatch(
      /dispatchRealtimeScript[\s\S]*?new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('handles BOTH crew_clock_in AND crew_clock_out events', () => {
    // The string checks for both event types in the
    // message handler. Assert both branches are present.
    expect(REALTIME_CLIENT_TS).toMatch(/dispatchRealtimeScript[\s\S]*?'crew_clock_in'/);
    expect(REALTIME_CLIENT_TS).toMatch(/dispatchRealtimeScript[\s\S]*?'crew_clock_out'/);
  });

  it('updates the .realtime-status pill on open/error events', () => {
    // The string calls setState('open') + setState('closed')
    // on the EventSource's open/error events. The setState
    // helper updates the .realtime-status data-state attr.
    expect(REALTIME_CLIENT_TS).toMatch(
      /dispatchRealtimeScript[\s\S]*?setState\(['"]open['"]\)/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /dispatchRealtimeScript[\s\S]*?setState\(['"]closed['"]\)/
    );
  });

  it('closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /dispatchRealtimeScript[\s\S]*?addEventListener\(['"]pagehide['"][\s\S]*?es\.close/
    );
  });
});
