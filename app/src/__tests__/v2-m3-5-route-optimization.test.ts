/**
 * v2 M3.5 (2026-08-20) — Route Optimization source-read tests (PR #5).
 *
 * Per M3.5-FIELD-OPS.md §1.6 (Daily route optimization) — Task #5
 * in the implementation order. Per author direction 2026-08-20, the
 * user-facing flow is ONE-CLICK APPLY + UNDO TOAST (no preview
 * surface, no multi-mode chip — the "Tightest" mode is collapsed
 * to a single button). This file locks in:
 *
 *   1. lib/optimizer.ts — pure-function optimizer (NN + 2-opt).
 *   2. POST /api/schedule/optimize — the apply endpoint.
 *   3. POST /api/schedule/optimize/revert — the undo endpoint.
 *   4. The dispatch day view — Optimize button (per-crew) + undo
 *      banner with auto-reload after 30s.
 *   5. The migration 0074 + Drizzle schema are unchanged from the
 *      pre-PR prep (they were written ahead of this PR per
 *      FUTURE-WORK.md §1.7 row 3 + 0074_route_optimizations.sql).
 *   6. The version chain test in v2-m2-plus-h7d8-session-closeout
 *      .test.ts is extended to expect 0.10.10.
 *
 * Lock-in tests: 30 source-read tests below. They are SHAPE tests
 * (string-against-file) to lock in the code structure, not
 * behavior tests — the behavior is exercised by the integration
 * test for the override cap + the schedule drag-drop tests.
 *
 * Cross-cutting rules enforced (locked-in):
 *   - Audit log record for the optimize (action='route_optimized').
 *   - audit_log record for the revert (action='route_optimization_reverted').
 *   - Per-entry before-snapshot in the audit metadata (the revert
 *     endpoint reads it).
 *   - One realtime event per affected entry on the apply + revert.
 *   - Single mode ("Tightest" = minimize drive + job duration);
 *     no Distance or Time mode chip in the UI.
 *   - Per-crew Optimize button inside the column header (no
 *     page-level Optimize button, no filter weirdness).
 *   - No SELECT 1 / no-op migration for 0074 — it creates the
 *     `route_optimizations` table + `idx_route_optimizations_org_crew_date`.
 *   - One-click flow — no preview modal, no "/optimize/preview".
 *   - 30s undo auto-reload + Esc/Escape dismissal (via reload).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const SCHEDULE_TS = readFileSync(
  join(__dirname, '..', 'routes', 'schedule.ts'),
  'utf8'
);
const APP_SCHEDULE_TS = readFileSync(
  join(__dirname, '..', 'routes', 'app-schedule.ts'),
  'utf8'
);
const OPTIMIZER_TS = readFileSync(
  join(__dirname, '..', 'lib', 'optimizer.ts'),
  'utf8'
);
const MIGRATION_0074 = readFileSync(
  join(__dirname, '..', '..', 'migrations', '0074_route_optimizations.sql'),
  'utf8'
);
const SCHEMA_TS = readFileSync(
  join(__dirname, '..', 'db', 'schema.ts'),
  'utf8'
);
const VERSION_CHAIN_TEST = readFileSync(
  join(__dirname, 'v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(
  join(__dirname, '..', '..', 'package.json'),
  'utf8'
);

// =============================================================================
// §1. lib/optimizer.ts — pure-function optimizer
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — lib/optimizer.ts', () => {
  it('exports optimizeRoute()', () => {
    expect(OPTIMIZER_TS).toMatch(/export function optimizeRoute/);
  });

  it('exports the OptimizerStop type', () => {
    expect(OPTIMIZER_TS).toMatch(/export interface OptimizerStop/);
  });

  it('exports the OptimizerResult type', () => {
    expect(OPTIMIZER_TS).toMatch(/export interface OptimizerResult/);
  });

  it('uses nearest-neighbor + 2-opt (the spec algorithm)', () => {
    expect(OPTIMIZER_TS).toMatch(/function nearestNeighbor/);
    expect(OPTIMIZER_TS).toMatch(/function twoOpt/);
  });

  it('uses 30 km/h as the default urban average (URBAN_SPEED_KMH = 30)', () => {
    // Either declared as a constant in optimizer.ts OR inherited via
    // the drive-time math. We check the constant on the call.
    expect(OPTIMIZER_TS).toMatch(/speedKmh:\s*number\s*=\s*30/);
  });

  it('is a pure-function lib (no I/O, no D1, no fetch)', () => {
    expect(OPTIMIZER_TS).not.toMatch(/getDb|c\.env|publishRealtimeEvent|fetch\(/);
  });
});

// =============================================================================
// §2. POST /api/schedule/optimize — the apply endpoint
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — POST /api/schedule/optimize', () => {
  it('is registered on the schedule Hono app (POST /optimize)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.post\(\s*['"]\/optimize['"]/
    );
  });

  it('requires business tier (inherited from schedule.use(\'*\', requireTier(\'business\')))', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.use\(['"]\*['"],\s*requireAuth,\s*requireTier\(['"]business['"]\)/);
  });

  it('validates the body shape { crewId: string, date: string }', () => {
    // The POST /optimize handler should validate crewId + date are strings.
    // Surface a specific check on the body type at handler entry.
    expect(SCHEDULE_TS).toMatch(/type OptimizeBody\s*=\s*\{[\s\S]*crewId:\s*string[\s\S]*date:\s*string/);
  });

  it('validates YYYY-MM-DD date shape (rejects free-form dates)', () => {
    // The handler hard-rejects non-YYYY-MM-DD strings with a 400
    // 'invalid_date'. The literal regex is /\^\d{4}-\d{2}-\d{2}$/.
    expect(SCHEDULE_TS).toMatch(/\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//);
  });

  it('verifies the crew exists in the org (404 otherwise)', () => {
    expect(SCHEDULE_TS).toMatch(/crew_not_found/);
  });

  it('returns 422 missing_geocodes when ANY building has null lat/lng', () => {
    expect(SCHEDULE_TS).toMatch(/missing_geocodes/);
  });

  it('returns 422 no_jobs when the crew has 0 jobs that day', () => {
    expect(SCHEDULE_TS).toMatch(/'no_jobs'[\s\S]*No jobs to optimize/);
  });

  it('excludes cancelled + completed entries from the query', () => {
    // The query should filter ne(status, 'cancelled') + ne(status, 'completed').
    expect(SCHEDULE_TS).toMatch(/ne\(schema\.scheduleEntries\.status, ['"]cancelled['"]\)/);
    expect(SCHEDULE_TS).toMatch(/ne\(schema\.scheduleEntries\.status, ['"]completed['"]\)/);
  });

  it('writes a route_optimizations row (audit trail)', () => {
    // The INSERT statement should be in the batch.
    expect(SCHEDULE_TS).toMatch(/INSERT OR IGNORE INTO route_optimizations/);
  });

  it('writes the per-entry before-snapshot to the audit metadata', () => {
    expect(SCHEDULE_TS).toMatch(/beforeEntryStartAt/);
  });

  it('writes an audit_log row with action=route_optimized', () => {
    expect(SCHEDULE_TS).toMatch(/action:\s*['"]route_optimized['"]/);
  });

  it('publishes a schedule_entry_updated realtime event per affected entry', () => {
    // The for-loop over newSchedule.entries publishes one event per row.
    expect(SCHEDULE_TS).toMatch(/for \(const \[entryId, times\] of newSchedule\.entries\(\)\)[\s\S]*?publishRealtimeEvent/);
  });
});

// =============================================================================
// §3. POST /api/schedule/optimize/revert — the undo endpoint
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — POST /api/schedule/optimize/revert', () => {
  it('is registered on the schedule Hono app (POST /optimize/revert)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.post\(\s*['"]\/optimize\/revert['"]/
    );
  });

  it('reads the most recent route_optimized audit row from audit_log', () => {
    expect(SCHEDULE_TS).toMatch(/action:\s*['"]route_optimized['"][\s\S]*?limit\(50\)/);
  });

  it('filters the audit row by crew + date from the metadata (multi-day supports fromDate too)', () => {
    // §12.4 polish (2026-08-20) — multi-day opt writes `fromDate`
    // instead of `forDate`. The revert endpoint matches either.
    expect(SCHEDULE_TS).toMatch(/meta\.forDate === body\.date \|\| meta\.fromDate === body\.date/);
  });

  it('returns 404 nothing_to_revert when no matching audit row is found', () => {
    expect(SCHEDULE_TS).toMatch(/'nothing_to_revert'/);
  });

  it('restores the per-entry start_at + end_at from beforeEntryStartAt', () => {
    // The statements loop reads before[eid].startAt + before[eid].endAt.
    expect(SCHEDULE_TS).toMatch(/snap\.startAt, snap\.endAt, now, eid, org\.id/);
  });

  it('writes an audit_log row with action=route_optimization_reverted', () => {
    expect(SCHEDULE_TS).toMatch(/action:\s*['"]route_optimization_reverted['"]/);
  });

  it('publishes a schedule_entry_updated realtime event per restored entry', () => {
    // The revert has its own publishRealtimeEvent loop after the batch.
    // We assert at least two publishRealtimeEvent call sites exist (apply + revert).
    const publishCount = (SCHEDULE_TS.match(/publishRealtimeEvent\(/g) || []).length;
    expect(publishCount).toBeGreaterThanOrEqual(2);
  });
});

// =============================================================================
// §4. dispatch day view — Optimize button + undo banner
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — dispatch day view UI', () => {
  it('renders the Optimize button per crew column header (NOT page-level)', () => {
    // The button must appear inside the crew-column header loop.
    // v0.10.22 (2026-08-20) — the column iteration switched from
    // crewMembers.map to crewsForDay.map (per-crew columns). The
    // data-optimize-crew value is the actual crew row id (was
    // the member id before; that was the bug).
    // The regex matches the optimize button + the use of crew.id
    // (the actual FK target) — the order can be either way because
    // renderCrewColumnHeader is defined before the for loop.
    expect(APP_SCHEDULE_TS).toMatch(/dispatch-optimize-btn[\s\S]*?data-optimize-crew="\$\{escapeAttr\(crew\.id\)\}"/);
    expect(APP_SCHEDULE_TS).toMatch(/for \(const crew of crewsForDay\)/);
  });

  it('passes the YYYY-MM-DD date via data-optimize-date', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-date="\$\{escapeAttr\(isoDateUtc\(dayMs\)\)\}"/);
  });

  it('passes the crewId via data-optimize-crew (the ACTUAL crew row id, not the member id)', () => {
    // v0.10.22 (2026-08-20) — the old code passed m.id (the member
    // user id) but the optimize API expects the crew row id. The
    // 2026-08-20 fix passes crew.id (the actual FK target).
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-crew="\$\{escapeAttr\(crew\.id\)\}"/);
  });

  it('does NOT render a page-level "Optimize" button in the action-bar', () => {
    // Match the action-bar block from the rendered HTML
    // (the SSR'd page) and assert no Optimize button in it.
    // The action-bar contains "+ New entry" + the realtime pill,
    // and that is the closed set the spec wants on this surface.
    const actionBarRe = /<div class="action-bar">[\s\S]*?<\/div>/;
    expect(APP_SCHEDULE_TS).toMatch(actionBarRe);
    const actionBarBlock = APP_SCHEDULE_TS.match(actionBarRe)![0];
    expect(actionBarBlock).not.toMatch(/Optimize/i);
  });

  it('does NOT render a 3-mode chip or dropdown (single mode per author direction 2026-08-20)', () => {
    // There must be no opt-mode dropdown on the dispatch page.
    expect(APP_SCHEDULE_TS).not.toMatch(/opt-mode|optMode|dropdown.*Distance|select.*Distance|select.*Duration/i);
    // The button label is the literal string "Optimize".
    expect(APP_SCHEDULE_TS).toMatch(/\bOptimize\b/);
  });

  it('ships an undo banner with the .dispatch-undo-toast CSS', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.dispatch-undo-toast\s*\{/);
  });

  it('the undo handler POSTs to /api/schedule/optimize/revert', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\/api\/schedule\/optimize\/revert/);
  });

  it('the undo banner auto-reloads after 30s', () => {
    // The 30s timeout + window.location.reload() is the dismissal.
    expect(APP_SCHEDULE_TS).toMatch(/setTimeout\([\s\S]*?window\.location\.reload\(\)/);
    expect(APP_SCHEDULE_TS).toMatch(/30000/);
  });
});

// =============================================================================
// §5. Migration 0074 + Drizzle schema (pre-existing from FUTURE-WORK prep)
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — migration 0074 + Drizzle schema', () => {
  it('migration 0074 creates route_optimizations table', () => {
    expect(MIGRATION_0074).toMatch(/CREATE TABLE IF NOT EXISTS route_optimizations \(/);
  });

  it('migration 0074 creates the (org_id, crew_id, for_date) index', () => {
    expect(MIGRATION_0074).toMatch(/CREATE INDEX IF NOT EXISTS idx_route_optimizations_org_crew_date/);
  });

  it('migration 0074 is runner-safe (no CREATE TRIGGER, no BEGIN...END)', () => {
    expect(MIGRATION_0074).not.toMatch(/CREATE TRIGGER/i);
    expect(MIGRATION_0074).not.toMatch(/BEGIN[\s\S]+END/);
  });

  it('Drizzle schema declares route_optimizations', () => {
    expect(SCHEMA_TS).toMatch(/export const routeOptimizations = sqliteTable\(\s*['"]route_optimizations['"]/);
  });
});

// =============================================================================
// §6. Version chain + package.json bump
// =============================================================================

// =============================================================================
// §7. D1 batch `this`-binding + statement-shape lock-in (2026-08-20 prod bugfix)
//
// Symptom: POST /api/schedule/optimize returned 500 with TWO cascading errors:
//
//   (A) "TypeError: Cannot read properties of undefined (reading
//       'alwaysPrimarySession')" — root cause: route extracted
//       `c.env.DB.batch` into a local variable and called it as a
//       free function. The D1 binding's `batch()` reads
//       `this.alwaysPrimarySession` internally; when called as a free
//       function, `this` is undefined and the read crashes.
//
//   (B) After fixing (A): "Error: D1_ERROR: Malformed input: [...]
//       should be {sql: string, params?: any[]} or an array of
//       these query objects" — root cause: workerd's D1 batch
//       validator expects D1PreparedStatement instances, not raw
//       `{ sql, params }` objects. The TS cast wrapper
//       `(c.env.DB as ...).batch(stmts)` accepts the loose shape but
//       the runtime validator rejects it. Fix: build each statement
//       via `c.env.DB.prepare(sql).bind(...params)` to get a real
//       D1PreparedStatement, then pass the array to
//       `c.env.DB.batch(preparedStatements)`.
//
// Same bug was duplicated across /optimize and /optimize/revert.
//
// Lock-in tests below assert (a) the call site uses the method form
// (not variable-extraction), (b) the call site uses
// `c.env.DB.prepare(sql).bind(...)` for each statement (not raw
// `{ sql, params }` objects), and (c) the fix comment names both
// gotchas so a future refactor that re-introduces either pattern
// trips an immediate failure.
// =============================================================================

describe('M3.5 §7 (2026-08-20 prod bugfix) — D1 batch call keeps `this` binding + uses prepared statements', () => {
  it('/optimize route calls c.env.DB.batch as a METHOD, not as a free function', () => {
    // The optimize handler must NOT contain `const batch = (c.env.DB as ...).batch;`
    // (the variable-extraction pattern that strips `this`).
    expect(SCHEDULE_TS).not.toMatch(/const\s+batch\s*=\s*\(c\.env\.DB[^)]+\)\.batch\s*;/);
  });

  it('/optimize route uses c.env.DB.prepare(sql).bind(...) for each statement', () => {
    // The fix uses `c.env.DB.prepare(sql).bind(...params)` per
    // statement (not raw `{ sql, params }` objects) because workerd's
    // D1 batch validator rejects plain objects — it expects
    // D1PreparedStatement instances.
    expect(SCHEDULE_TS).toMatch(/c\.env\.DB\.prepare\([\s\S]{0,40}\)\.bind\(/);
  });

  it('/optimize route calls c.env.DB.batch(preparedStatements) — method invocation with valid shape', () => {
    // The optimize handler must call `c.env.DB.batch(preparedStatements)` —
    // a method call with a valid D1PreparedStatement[]. The variable
    // name doesn't matter; the call site must be a method on c.env.DB.
    expect(SCHEDULE_TS).toMatch(/c\.env\.DB\.batch\(/);
  });

  it('/optimize/revert route also fixes both `this`-binding + statement-shape bugs', () => {
    // Same pattern duplicated across two endpoints. Both must:
    //   - avoid the variable-extraction pattern
    //   - use prepare(sql).bind(...params) per statement
    const variableExtractionMatches = SCHEDULE_TS.match(/const\s+batch\s*=\s*\(c\.env\.DB[^)]+\)\.batch\s*;/g);
    expect(variableExtractionMatches).toBeNull();
    // Count prepare(sql).bind(...) occurrences — must be >= 2
    // (one per endpoint that uses batch).
    const prepareBindMatches = SCHEDULE_TS.match(/c\.env\.DB\.prepare\([^)]+\)\.bind\(/g);
    expect(prepareBindMatches?.length).toBeGreaterThanOrEqual(2);
  });

  it('/optimize route keeps a comment explaining BOTH `this`-binding + statement-shape pitfalls', () => {
    // The fix comment must reference BOTH `alwaysPrimarySession`
    // (the `this`-binding gotcha) AND `D1PreparedStatement` (the
    // statement-shape gotcha) so future agents understand both
    // pitfalls the fix is protecting against.
    expect(SCHEDULE_TS).toMatch(/alwaysPrimarySession/);
    expect(SCHEDULE_TS).toMatch(/D1PreparedStatement/);
  });
});

// =============================================================================
// §8. M3.5 §12.4 polish (2026-08-20) — multi-day optimization, preview modal,
// "Optimize all" header button, route_optimizations.range_days column.
//
// Coverage:
//   - POST /api/schedule/optimize/preview returns the proposed schedule
//     WITHOUT writing (the modal renders it before Apply)
//   - POST /api/schedule/optimize/range accepts {crewId, fromDate, days}
//     and optimizes each day independently (per-day anchoring)
//   - The dispatch day-header has an "Optimize all" button that opens
//     a single modal aggregating all crews' previews
//   - The dispatch day-view Preview button opens the per-crew modal
//   - The route_optimizations table has the range_days column
//   - The revert endpoint handles multi-day audit rows (matches
//     crewId + fromDate, not just crewId + forDate)
//   - lib/optimizer.ts exposes buildSchedule + totalSecondsForStops
//     (used by /preview, /optimize, /optimize/range)
//   - Migration 0077 is in the journal + applied to prod
// =============================================================================

describe('M3.5 §12.4 (2026-08-20) — save-as-draft preview endpoint', () => {
  it('registers POST /optimize/preview on the schedule Hono app', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.post\(\s*['"]\/optimize\/preview['"]/);
  });

  it('the preview endpoint imports buildSchedule + totalSecondsForStops', () => {
    // The preview endpoint reuses the same optimizer math as the
    // /optimize commit endpoint. Lock in that the shared helpers
    // are imported — prevents drift between the two endpoints.
    expect(SCHEDULE_TS).toMatch(/buildSchedule/);
    expect(SCHEDULE_TS).toMatch(/totalSecondsForStops/);
  });

  it('lib/optimizer.ts exports buildSchedule + totalSecondsForStops', () => {
    const OPTIMIZER = readFileSync(join(__dirname, '..', 'lib', 'optimizer.ts'), 'utf-8');
    expect(OPTIMIZER).toMatch(/export function buildSchedule/);
    expect(OPTIMIZER).toMatch(/export function totalSecondsForStops/);
  });
});

describe('M3.5 §12.4 (2026-08-20) — multi-day optimization endpoint', () => {
  it('registers POST /optimize/range on the schedule Hono app', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.post\(\s*['"]\/optimize\/range['"]/);
  });

  it('the range endpoint caps days at RANGE_MAX_DAYS = 7', () => {
    // The safety bound: a malformed request can't ask for 365 days.
    expect(SCHEDULE_TS).toMatch(/RANGE_MAX_DAYS\s*=\s*7/);
  });

  it('the range endpoint defaults days to 3 (today + 2)', () => {
    expect(SCHEDULE_TS).toMatch(/RANGE_DEFAULT_DAYS\s*=\s*3/);
  });

  it('the range endpoint writes range_days to route_optimizations', () => {
    // Multi-day opt must persist the window size so the revert
    // endpoint can find the matching audit row later.
    expect(SCHEDULE_TS).toMatch(/range_days/);
  });
});

describe('M3.5 §12.4 (2026-08-20) — preview modal + Optimize all UI', () => {
  it('the per-crew button is now a "Preview" button (not "Optimize")', () => {
    // Per author direction 2026-08-20: the modal IS the surface for
    // §12.4 item 2 (save-as-draft). The per-crew button opens the
    // modal with the proposed schedule + Apply/Discard.
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-mode="preview"/);
    expect(APP_SCHEDULE_TS).toMatch(/>Preview</);
  });

  it('the day-header has an "Optimize all" button', () => {
    // §12.4 item 1 (per-crew opt, page-wide batch variant): the
    // day-header button collects every crew with ≥2 jobs and
    // opens a single modal aggregating their previews.
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-all="1"/);
    expect(APP_SCHEDULE_TS).toMatch(/>Optimize all</);
  });

  it('the modal CSS class .dispatch-preview-modal-wrap is present', () => {
    // The modal needs its own CSS (not the page's `.dispatch-shell`).
    // Lock in the class name so the JS doesn't break if the CSS
    // gets renamed.
    expect(APP_SCHEDULE_TS).toMatch(/\.dispatch-preview-modal-wrap\s*\{/);
    expect(APP_SCHEDULE_TS).toMatch(/\.dispatch-preview-modal\s*\{/);
  });

  it('the preview modal calls /api/schedule/optimize/preview', () => {
    // The modal's fetch URL must match the new endpoint — NOT the
    // commit endpoint (which would apply without confirmation).
    expect(APP_SCHEDULE_TS).toMatch(/\/api\/schedule\/optimize\/preview/);
  });

  it('the preview modal Apply button calls /api/schedule/optimize (commit)', () => {
    // The commit happens only on Apply (not on modal open).
    // The Apply handler is the commitSingle() function — it
    // calls /api/schedule/optimize when invoked.
    expect(APP_SCHEDULE_TS).toMatch(/commitSingle/);
    // Verify the commitSingle function fetches /optimize (not /preview).
    expect(APP_SCHEDULE_TS).toMatch(/function commitSingle[\s\S]{0,400}fetch\(\s*['"]\/api\/schedule\/optimize['"]/);
  });
});

describe('M3.5 §12.4 (2026-08-20) — route_optimizations.range_days column + revert fix', () => {
  it('the Drizzle schema declares routeOptimizations.rangeDays', () => {
    expect(SCHEMA_TS).toMatch(/rangeDays:\s*integer\(['"]range_days['"]\)/);
  });

  it('the schema has a NOT NULL DEFAULT 1 on rangeDays (single-day legacy rows are 1)', () => {
    expect(SCHEMA_TS).toMatch(/rangeDays:\s*integer\(['"]range_days['"]\)[^;]*\.notNull\(\)\.default\(1\)/);
  });

  it('migration 0077_route_optimizations_range_days.sql exists', () => {
    expect(existsSync(join(__dirname, '..', '..', 'migrations', '0077_route_optimizations_range_days.sql')))
      .toBe(true);
  });

  it('the migration ALTER TABLE adds the range_days column', () => {
    const sql = readFileSync(
      join(__dirname, '..', '..', 'migrations', '0077_route_optimizations_range_days.sql'),
      'utf-8'
    );
    expect(sql).toMatch(/ALTER TABLE route_optimizations ADD COLUMN range_days INTEGER NOT NULL DEFAULT 1/);
  });

  it('the migration creates the (org, crew, date, range) composite index', () => {
    const sql = readFileSync(
      join(__dirname, '..', '..', 'migrations', '0077_route_optimizations_range_days.sql'),
      'utf-8'
    );
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_route_optimizations_org_crew_range/);
  });

  it('the migration journal has idx 77 for 0077', () => {
    const journal = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'migrations', 'meta', '_journal.json'), 'utf-8')
    );
    const entry = journal.entries.find((e: { tag: string }) => e.tag === '0077_route_optimizations_range_days');
    expect(entry).toBeDefined();
    expect(entry.idx).toBe(77);
  });

  it('the revert endpoint matches multi-day audit rows (crewId + fromDate)', () => {
    // The multi-day opt writes `fromDate` to metadata; the single-day
    // opt writes `forDate`. The revert endpoint must match either so
    // a single /optimize/revert call can undo both shapes.
    expect(SCHEDULE_TS).toMatch(/meta\.forDate === body\.date \|\| meta\.fromDate === body\.date/);
  });
});

describe('M3.5 §1.6 / §6 Task #5 — version chain + package.json', () => {
  it('package.json version is at least 0.10.10 (Task #5 chain, advanced by Task #2 geocode cron to 0.10.11, then by the M3.5 schedule/dispatch rebuild to 0.10.12, then by the Optimize button `this`-binding bugfix to 0.10.13, then by the M3.5 §12.4 polish to 0.10.14, then to 0.10.15 by Task #6 photos, then to 0.10.16 by Task #7 GPS, then to 0.10.17 by Task #9.5 Team Settings, then to 0.10.18 by Task #7 Maps handoff, then to 0.10.19 by Task #12 recurring schedule, then to 0.10.20 by the cancelSeries D1 meta.changes bugfix, then to 0.10.21 by Task #8 crew app, then to 0.10.22 by the crews-as-columns fix, then to 0.11.13 by the topbar Safari compositing fix', () => {
    expect(PACKAGE_JSON).toMatch(/"version":\s*"(0\.10\.(1[0123456789]|2[0123456789]|3[0-9]|4[0-8])|0\.11\.1[34])"/);
  });

  it('H7d.8 session-closeout test extends the chain to 0.10.10', () => {
    // The version-chain test should mention 0.10.10 somewhere.
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.10/);
  });
});
