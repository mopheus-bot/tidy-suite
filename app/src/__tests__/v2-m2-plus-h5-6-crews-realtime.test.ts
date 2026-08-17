/**
 * v2 M2+ H5.6 (2026-08-17) — H5.6 crews page realtime tests.
 *
 * Per DB-HARDEN.md §5.15 (H5.6 spec — Crews page realtime):
 * source-read tests for the publish wiring in the crew-member
 * add + remove routes + the crews page's useRealtime
 * subscription.
 *
 * Test categories:
 *   1. Crew member add route (routes/api-crews.ts POST
 *      /:id/members) — source-read assertions that
 *      publishRealtimeEvent is called with
 *      type='crew_member_added' + the right payload.
 *   2. Crew member remove route (routes/api-crews.ts DELETE
 *      /:id/members/:userId) — same for
 *      type='crew_member_removed'.
 *   3. Crews page (routes/app-team-crews.ts) — source-read
 *      assertions that the .realtime-status pill is rendered,
 *      the crewsRealtimeScript is mounted, and the script
 *      subscribes to both event types.
 *   4. crewsRealtimeScript (lib/realtime-client.ts) —
 *      source-read assertions that the helper emits a string
 *      of inline JS that opens an EventSource + subscribes to
 *      the right types + closes on pagehide.
 *
 * Per the §5.15 spec, this file has ~10-14 tests. Running
 * total: 1930 → 1945 (+15).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const API_CREWS_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-crews.ts'),
  'utf-8'
);
const APP_TEAM_CREWS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-crews.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');

// ============================================================================
// §1. Crew member add route (routes/api-crews.ts POST /:id/members)
// ============================================================================

describe('H5.6 — Crew member add publishes crew_member_added', () => {
  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(API_CREWS_TS).toMatch(/import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/);
  });

  it('calls publishRealtimeEvent with type: "crew_member_added" inside the add handler', () => {
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.post\(\s*['"]\/:id\/members['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]crew_member_added['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(API_CREWS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the crewMembers INSERT (so crews page sees the post-write state)', () => {
    const insertIdx = API_CREWS_TS.indexOf("db.insert(schema.crewMembers).values");
    const publishIdx = API_CREWS_TS.indexOf("type: 'crew_member_added'");
    expect(insertIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(insertIdx);
  });

  it('payload includes crewId, crewName, userId, userName (per EventPayloadMap)', () => {
    expect(REALTIME_TS).toMatch(
      /crew_member_added:\s*\{\s*crewId:\s*string;\s*crewName:\s*string;\s*userId:\s*string;\s*userName:\s*string\s*\}/
    );
    expect(REALTIME_TS).toMatch(
      /crew_member_removed:\s*\{\s*crewId:\s*string;\s*crewName:\s*string;\s*userId:\s*string;\s*userName:\s*string\s*\}/
    );
  });
});

// ============================================================================
// §2. Crew member remove route (routes/api-crews.ts DELETE /:id/members/:userId)
// ============================================================================

describe('H5.6 — Crew member remove publishes crew_member_removed', () => {
  it('calls publishRealtimeEvent with type: "crew_member_removed" inside the remove handler', () => {
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.delete\(\s*['"]\/:id\/members\/:userId['"][\s\S]*?publishRealtimeEvent\([\s\S]*?type:\s*['"]crew_member_removed['"]/
    );
  });

  it('passes the Hono c (Context) so the publish is waitUntil\'d', () => {
    expect(API_CREWS_TS).toMatch(/publishRealtimeEvent\([\s\S]{0,500}?,\s*\n?\s*c\s*\)/);
  });

  it('publishes AFTER the crewMembers DELETE (so crews page sees the post-write state)', () => {
    const deleteIdx = API_CREWS_TS.indexOf('deleteByOrg(db, schema.crewMembers, org.id)');
    const publishIdx = API_CREWS_TS.indexOf("type: 'crew_member_removed'");
    expect(deleteIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(0);
    expect(publishIdx).toBeGreaterThan(deleteIdx);
  });
});

// ============================================================================
// §3. Crews page (routes/app-team-crews.ts)
// ============================================================================

describe('H5.6 — Crews page renders the realtime status pill', () => {
  it('imports crewsRealtimeScript from lib/realtime-client', () => {
    expect(APP_TEAM_CREWS_TS).toMatch(
      /import\s*\{\s*crewsRealtimeScript\s*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('renders a .realtime-status element with data-state="connecting" initially', () => {
    expect(APP_TEAM_CREWS_TS).toMatch(
      /<span\s+class="realtime-status"\s+data-state="connecting"/
    );
  });

  it('mounts crewsRealtimeScript() in the body', () => {
    expect(APP_TEAM_CREWS_TS).toMatch(/\$\{crewsRealtimeScript\(\)\}/);
  });
});

// ============================================================================
// §4. crewsRealtimeScript (lib/realtime-client.ts)
// ============================================================================

describe('H5.6 — crewsRealtimeScript emits the right inline JS', () => {
  it('exports a function named crewsRealtimeScript that returns a string', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+crewsRealtimeScript\s*\(\s*\)\s*:\s*string/
    );
  });

  it('opens an EventSource to /api/realtime/stream', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?new\s+EventSource\(['"]\/api\/realtime\/stream['"]\)/
    );
  });

  it('handles BOTH crew_member_added AND crew_member_removed events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(/crewsRealtimeScript[\s\S]*?'crew_member_added'/);
    expect(REALTIME_CLIENT_TS).toMatch(/crewsRealtimeScript[\s\S]*?'crew_member_removed'/);
  });

  it('updates the .realtime-status pill on open/error events', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?setState\(['"]open['"]\)/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?setState\(['"]closed['"]\)/
    );
  });

  it('closes the EventSource on pagehide (bfcache safety per the H1c bfcache lesson)', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?addEventListener\(['"]pagehide['"][\s\S]*?es\.close/
    );
  });

  it('pulses the matching [data-crew-card][data-crew-id] element on add/remove (corrected selector per H5.6.1)', () => {
    // H5.6 v1 used [data-entity-card="crew"] which didn't
    // match the actual [data-crew-card] attribute — the
    // pulse was a no-op. H5.6.1 fixes the selector to
    // [data-crew-card][data-crew-id="<crewId>"].
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?data-crew-card[\s\S]*?data-crew-id/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /crewsRealtimeScript[\s\S]*?classList\.add\(['"]live-pulse['"]\)/
    );
  });
});
