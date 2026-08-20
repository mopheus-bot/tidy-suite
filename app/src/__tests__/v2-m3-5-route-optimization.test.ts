/**
 * v2 M3.5 (2026-08-20) — Route Optimization source-read tests (PR #5).
 *
 * Per M3.5-FIELD-OPS.md §1.6 (Daily route optimization) — Task #5
 * in the implementation order. Per user direction 2026-08-20, the
 * user-facing flow is ONE-CLICK APPLY + UNDO TOAST (no preview
 * surface, no multi-mode chip — the "Tightest" mode is collapsed
 * to a single button). This file locks in:
 *
 *   1. lib/optimizer.ts — pure-function optimizer (NN + 2-opt).
 *   2. POST /api/dispatch/optimize — the apply endpoint.
 *   3. POST /api/dispatch/optimize/revert — the undo endpoint.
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
import { readFileSync } from 'fs';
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
// §2. POST /api/dispatch/optimize — the apply endpoint
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — POST /api/dispatch/optimize', () => {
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
// §3. POST /api/dispatch/optimize/revert — the undo endpoint
// =============================================================================

describe('M3.5 §1.6 / §6 Task #5 — POST /api/dispatch/optimize/revert', () => {
  it('is registered on the schedule Hono app (POST /optimize/revert)', () => {
    expect(SCHEDULE_TS).toMatch(
      /schedule\.post\(\s*['"]\/optimize\/revert['"]/
    );
  });

  it('reads the most recent route_optimized audit row from audit_log', () => {
    expect(SCHEDULE_TS).toMatch(/action:\s*['"]route_optimized['"][\s\S]*?limit\(50\)/);
  });

  it('filters the audit row by crew + date from the metadata', () => {
    expect(SCHEDULE_TS).toMatch(/meta\.crewId === body\.crewId && meta\.forDate === body\.date/);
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
    expect(APP_SCHEDULE_TS).toMatch(
      /crewMembers\.map\(\(m\) => \{[\s\S]*?dispatch-optimize-btn[\s\S]*?data-optimize-crew=/
    );
  });

  it('passes the YYYY-MM-DD date via data-optimize-date', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-date="\$\{escapeAttr\(isoDateUtc\(dayMs\)\)\}"/);
  });

  it('passes the crewId via data-optimize-crew', () => {
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-crew="\$\{escapeAttr\(m\.id\)\}"/);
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

  it('does NOT render a 3-mode chip or dropdown (single mode per user direction 2026-08-20)', () => {
    // There must be no opt-mode dropdown on the dispatch page.
    expect(APP_SCHEDULE_TS).not.toMatch(/opt-mode|optMode|dropdown.*Distance|select.*Distance|select.*Duration/i);
    // The button label is the literal string "Optimize".
    expect(APP_SCHEDULE_TS).toMatch(/\bOptimize\b/);
  });

  it('ships an undo banner with the .dispatch-undo-toast CSS', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\.dispatch-undo-toast\s*\{/);
  });

  it('the undo handler POSTs to /api/dispatch/optimize/revert', () => {
    expect(APP_SCHEDULE_TS).toMatch(/\/api\/dispatch\/optimize\/revert/);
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

describe('M3.5 §1.6 / §6 Task #5 — version chain + package.json', () => {
  it('package.json version is at least 0.10.10 (Task #5 chain, advanced by Task #2 geocode cron to 0.10.11, then by the M3.5 schedule/dispatch rebuild to 0.10.12)', () => {
    expect(PACKAGE_JSON).toMatch(/"version":\s*"0\.10\.(1[012])"/);
  });

  it('H7d.8 session-closeout test extends the chain to 0.10.10', () => {
    // The version-chain test should mention 0.10.10 somewhere.
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.10/);
  });
});
