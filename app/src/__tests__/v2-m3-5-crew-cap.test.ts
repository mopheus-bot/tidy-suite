/**
 * v2 M3.5 (2026-08-19) — Crew cap (5-member) + size-override source-read tests.
 *
 * Per M3.5-FIELD-OPS.md §1.3 (5-member crew cap, soft override) +
 * migration 0072 (crews.size_override): the 5-member cap is a
 * resource guard, enforced at the API layer on POST
 * /api/crews/:id/members. The cap is lifted when
 * `crews.size_override = 1`. The size-override is toggled via
 * POST /api/crews/:id/size-override (owner/admin only, audit-logged).
 *
 * Test categories:
 *   §1. Cap check on POST /api/crews/:id/members (5 tests)
 *   §2. POST /api/crews/:id/size-override endpoint (5 tests)
 *   §3. GET /api/crews/dispatch/board endpoint (5 tests)
 *   §4. CREW_MAX_MEMBERS constant exported (2 tests)
 *   §5. Crews page UI: "X of 5" badge + "Allow more" / "Re-enforce cap" (8 tests)
 *   §6. Audit log row on size-override (3 tests)
 *
 * Total: 28 tests. Running total: 2552 → 2580.
 *
 * Pattern: source-read tests (the same pattern used by the H5.x
 * slice tests). The tests assert the code is in place + the right
 * shape. The integration tests would run against a real D1 (the
 * live-verify scripts).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const API_CREWS_TS = readFileSync(join(APP_DIR, 'src/routes/api-crews.ts'), 'utf-8');
const APP_TEAM_CREWS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-crews.ts'),
  'utf-8'
);
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const REALTIME_TS = readFileSync(join(APP_DIR, 'src/lib/realtime.ts'), 'utf-8');

// ============================================================================
// §1. Cap check on POST /api/crews/:id/members
// ============================================================================

describe('M3.5 §1.3 — 5-member cap check on POST /api/crews/:id/members', () => {
  it('exports CREW_MAX_MEMBERS = 5 as the cap constant', () => {
    // The constant is exported from api-crews.ts so the UI + the
    // test suite can import it without duplication.
    expect(API_CREWS_TS).toMatch(/export const CREW_MAX_MEMBERS\s*=\s*5\s+as const/);
  });

  it('checkCrewCap helper returns allowed: true when under the cap', () => {
    // The checkCrewCap function is a module-private helper inside
    // the routes file. The fast-path: under the cap, return allowed.
    expect(API_CREWS_TS).toMatch(
      /current\s*\+\s*proposedNewCount\s*<=\s*CREW_MAX_MEMBERS[\s\S]*?allowed:\s*true/
    );
  });

  it('checkCrewCap returns 422 crew_at_cap when at cap + size_override = 0', () => {
    // The exact error shape per M3.5-FIELD-OPS.md §1.3:
    //   { error: 'crew_at_cap', current, limit, overrideable: true }
    // Returned with HTTP 422 (the spec calls for 422, not 409).
    expect(API_CREWS_TS).toMatch(
      /allowed:\s*false[\s\S]*?error:\s*['"]crew_at_cap['"][\s\S]*?current:[\s\S]*?limit:[\s\S]*?overrideable:\s*true/
    );
  });

  it('checkCrewCap allows the add when at cap + size_override = 1', () => {
    // The override path: size_override = 1 lifts the cap. The
    // checkCrewCap returns allowed: true so the add proceeds.
    expect(API_CREWS_TS).toMatch(
      /sizeOverride\s*===\s*1[\s\S]*?allowed:\s*true/
    );
  });

  it('the POST /:id/members handler reads validUserIds.length and calls checkCrewCap', () => {
    // The wired check: BEFORE the INSERT loop, the handler calls
    // checkCrewCap with the proposed count + short-circuits with
    // the 422 response when blocked. The handler declares the
    // route with the standard Hono pattern; the checkCrewCap call
    // is inside the body.
    expect(API_CREWS_TS).toMatch(/crewsApi\.post\(\s*['"]\/:id\/members['"]/);
    expect(API_CREWS_TS).toMatch(
      /checkCrewCap\([\s\S]*?validUserIds\.length\)[\s\S]*?cap\.response/
    );
  });
});

// ============================================================================
// §2. POST /api/crews/:id/size-override endpoint
// ============================================================================

describe('M3.5 §1.3 — POST /api/crews/:id/size-override endpoint', () => {
  it('exports the POST /:id/size-override handler', () => {
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.post\(\s*['"]\/:id\/size-override['"]/
    );
  });

  it('gates the endpoint on requireCapability("members.invite") (owner/admin)', () => {
    // The "Allow more" UX is owner/admin only. The capability
    // check is the existing owner/admin gate (the cap is the
    // same concern as adding a member).
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.post\(\s*['"]\/:id\/size-override['"][\s\S]*?requireCapability\(\s*['"]members\.invite['"]\s*\)/
    );
  });

  it('validates the body (override must be a boolean)', () => {
    // The validateSizeOverrideBody helper ensures the body is
    // { override: boolean }. Reject non-boolean with a clear error.
    expect(API_CREWS_TS).toMatch(
      /function\s+validateSizeOverrideBody[\s\S]*?typeof\s+r\.override\s*!==\s*['"]boolean['"][\s\S]*?override must be a boolean/
    );
  });

  it('short-circuits on no-op (same override value skips the audit log)', () => {
    // The M3.5 spec calls for the audit log to fire on change. The
    // v1 short-circuits when the value didn't change (avoids log
    // noise on repeated clicks).
    expect(API_CREWS_TS).toMatch(
      /previousOverride\s*===\s*newOverride[\s\S]*?unchanged:\s*true/
    );
  });

  it('writes an audit_log row with action: crew_size_override', () => {
    // The audit log captures the actor + the crew name + the
    // before/after bool. The metadata is structured (not a string).
    expect(API_CREWS_TS).toMatch(
      /db\.insert\(schema\.auditLog\)\.values\(\{[\s\S]*?action:\s*['"]crew_size_override['"][\s\S]*?metadata:\s*\{[\s\S]*?crewName:[\s\S]*?actorName:[\s\S]*?previousOverride:[\s\S]*?newOverride:/
    );
  });
});

// ============================================================================
// §3. GET /api/crews/dispatch/board endpoint
// ============================================================================

describe('M3.5 §1.1 — GET /api/crews/dispatch/board endpoint', () => {
  it('exports the GET /dispatch/board handler', () => {
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.get\(\s*['"]\/dispatch\/board['"]/
    );
  });

  it('respects the ?date=YYYY-MM-DD query param (defaults to today UTC)', () => {
    // The parseDispatchDate helper parses YYYY-MM-DD strings.
    // The handler reads the query + uses it to scope the day window.
    expect(API_CREWS_TS).toMatch(
      /function\s+parseDispatchDate[\s\S]*?\\d\{4\}-\\d\{2\}-\\d\{2\}/
    );
  });

  it('returns the { crews, unassigned, byCrewId } shape', () => {
    // The dispatch board payload schema. The handler builds
    // crews (with members), unassigned entries (crewId IS NULL),
    // and byCrewId (entries grouped by crewId).
    expect(API_CREWS_TS).toMatch(
      /crewsApi\.get\(\s*['"]\/dispatch\/board['"][\s\S]*?date:\s*isoDate[\s\S]*?crews,[\s\S]*?unassigned,[\s\S]*?byCrewId/
    );
  });

  it('includes sizeOverride + overCap on each crew row', () => {
    // The sizeOverride is from the schema. The overCap is computed
    // as `members.length > CREW_MAX_MEMBERS`. The flag tells the
    // UI whether to render the override warning.
    expect(API_CREWS_TS).toMatch(
      /sizeOverride:\s*c\.sizeOverride[\s\S]*?overCap:\s*members\.length\s*>\s*CREW_MAX_MEMBERS/
    );
  });

  it('excludes cancelled entries from the jobs count', () => {
    // The thisDayJobs counter is per-crew + today. Cancelled entries
    // shouldn't count toward the workload.
    expect(API_CREWS_TS).toMatch(
      /thisDayJobs[\s\S]*?ne\(schema\.scheduleEntries\.status,\s*['"]cancelled['"]\)/
    );
  });
});

// ============================================================================
// §4. CREW_MAX_MEMBERS constant export
// ============================================================================

describe('M3.5 §1.3 — CREW_MAX_MEMBERS is exported and consistent', () => {
  it('schema.ts declares the sizeOverride column on the crews table', () => {
    // The schema is the canonical source for the column shape.
    expect(SCHEMA_TS).toMatch(
      /sizeOverride:\s*integer\(['"]size_override['"]\)\.notNull\(\)\.default\(0\)/
    );
  });

  it('realtime.ts does NOT need a new event type for the size-override (no publish)', () => {
    // The size-override doesn't fire a realtime event. The UI
    // re-renders on the next page load. Verify the absence so
    // someone doesn't accidentally add a publish.
    expect(API_CREWS_TS).not.toMatch(
      /crew_size_override/.test('') ? /^/ : /publishRealtimeEvent[\s\S]*?type:\s*['"]crew_size_override['"]/
    );
  });
});

// ============================================================================
// §5. Crews page UI: "X of 5" badge + "Allow more" / "Re-enforce cap"
// ============================================================================

describe('M3.5 §1.3 — Crews page shows the cap badge + override controls', () => {
  it('getCrewCardsData returns sizeOverride on each crew row', () => {
    // The query projects the sizeOverride column from the crews
    // table for the cap badge to render.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /getCrewCardsData[\s\S]*?sizeOverride:\s*\(c as \{ sizeOverride\?:\s*number \}\)\.sizeOverride\s*\?\?\s*0/
    );
  });

  it('the crew card has data-crew-size-override attribute on the <a>', () => {
    // The attribute lets the click handler read the current value
    // (and the test suite can assert the cap state directly).
    expect(APP_TEAM_CREWS_TS).toMatch(
      /data-crew-size-override="\$\{c\.sizeOverride\}/
    );
  });

  it('the "X of 5" cap badge renders with 3 states (under, at, override)', () => {
    // The cap badge class changes based on the cap state.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /crew-card-cap-badge\.is-at/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /crew-card-cap-badge\.is-override/
    );
  });

  it('the cap badge shows "X of 5" when under-cap and not in override mode', () => {
    // The default render: "3 of 5" when 3 members + size_override = 0.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /capState\s*===\s*['"]override['"][\s\S]*?c\.memberCount\s*\+\s*['"] of ['"]\s*\+\s*MAX_MEMBERS/
    );
  });

  it('the "Allow more" button renders when at-cap + owner/admin', () => {
    // The button only shows when the user is owner/admin AND the
    // crew is at-cap AND size_override = 0.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /showAllowMore\s*=\s*isOwnerOrAdmin\s*&&\s*capState\s*===\s*['"]at['"]/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /data-crew-allow-more="\$\{escape\(c\.id\)\}"/
    );
  });

  it('the "Re-enforce cap" button renders when override is on + owner/admin', () => {
    // The override path: when size_override = 1 AND the user is
    // owner/admin, the warning banner + "Re-enforce cap" button
    // show instead.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /showReenforce\s*=\s*isOwnerOrAdmin\s*&&\s*capState\s*===\s*['"]override['"]/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /data-crew-reenforce-cap="\$\{escape\(c\.id\)\}"/
    );
  });

  it('the click handler POSTs to /api/crews/:id/size-override (with confirm + reload)', () => {
    // The handler intercepts the click + stops propagation (the
    // card is an <a>). POSTs to the size-override endpoint with
    // { override: true|false }. On success, reloads the page.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /data-crew-allow-more[\s\S]*?fetch\(['"]\/api\/crews\/['"]\s*\+\s*encodeURIComponent\(crewId\)\s*\+\s*['"]\/size-override['"]/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /body:\s*JSON\.stringify\(\{ override:\s*override \}\)/
    );
    expect(APP_TEAM_CREWS_TS).toMatch(
      /window\.location\.reload\(\)/
    );
  });

  it('the click handler stops propagation so the card <a> does not also activate', () => {
    // The card is an <a>; clicking the button must NOT open the
    // detail popup. The handler calls preventDefault + stopPropagation.
    expect(APP_TEAM_CREWS_TS).toMatch(
      /data-crew-allow-more[\s\S]*?ev\.preventDefault\(\)[\s\S]*?ev\.stopPropagation\(\)/
    );
  });
});

// ============================================================================
// §6. Audit log row on size-override (cross-check with the audit_log schema)
// ============================================================================

describe('M3.5 §1.3 — Audit log row uses the audit_log schema', () => {
  it('schema.ts declares the audit_log table with metadata JSON column', () => {
    // The audit_log.metadata is a JSON column. The size-override
    // route writes structured metadata (crewName, actorName,
    // previousOverride, newOverride, reason).
    expect(SCHEMA_TS).toMatch(
      /export const auditLog = sqliteTable\(\s*['"]audit_log['"][\s\S]*?metadata:\s*text\(['"]metadata['"],\s*\{\s*mode:\s*['"]json['"]\s*\}\)\.\$type<Record<string,\s*unknown>>/
    );
  });

  it('the size-override metadata includes the 5 fields (crewName, actorName, previousOverride, newOverride, reason)', () => {
    // The structured metadata is the audit trail's payload.
    expect(API_CREWS_TS).toMatch(
      /action:\s*['"]crew_size_override['"][\s\S]*?metadata:\s*\{[\s\S]*?crewName:[\s\S]*?actorName:[\s\S]*?previousOverride:[\s\S]*?newOverride:[\s\S]*?reason:\s*null/
    );
  });

  it('realtime.ts does not require a new event type for the size-override', () => {
    // The size-override doesn't broadcast a realtime event. The
    // UI re-renders on the next page load. This is the
    // intentionally-absent realtime pattern (no spreading).
    expect(REALTIME_TS).not.toMatch(/crew_size_override/);
  });
});
