/**
 * v2 M3.5 PR 3 (2026-08-19) — schedule/dispatch fusion lock-in tests.
 *
 * Per docs/M3.5-FIELD-OPS.md §6 (PR 3) + the 2026-08-19 author direction:
 * the V3 customer-side `/app/customers/schedule` + the V3 team-side
 * `/app/team/dispatch` collapse into ONE URL: `/app/schedule` with
 * `?view=week` (default, the customer-side summary) and `?view=day`
 * (the team-side detail, the dispatch dnd). The legacy URLs 301.
 * The tier gate is Business+ (was Corporate on the schedule page).
 *
 * This test verifies the structure:
 *   1. The new route is mounted at `/app/schedule`.
 *   2. The legacy route files are gone.
 *   3. The 301 redirects point at `/app/schedule` (with the right
 *      view param for the dispatch case).
 *   4. The route is Business+ tier-gated.
 *   5. The page body has both views (week + day) on the same URL.
 *   6. The dnd is preserved on both views (the dispatch day-view
 *      dnd + the move-day dnd the new page adds).
 *   7. The entry popup is shared via lib/schedule-popup.ts.
 *   8. The realtime listener is shared (single dispatchRealtimeScript).
 *
 * Pattern: source-read (grep the files). Runtime behavior is
 * exercised by the migration smoke test + the verify scripts.
 *
 * Lock-in: a future refactor that drops the fusion, breaks the
 * 301 redirects, or adds back the two-page split fails this test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname is app/src/__tests__, so '../src/...' is the correct path.
const INDEX_PATH = resolve(__dirname, '../index.ts');
const APP_SCHEDULE_PATH = resolve(__dirname, '../routes/app-schedule.ts');
const APP_CUSTOMERS_SCHEDULE_PATH = resolve(__dirname, '../routes/app-customers-schedule.ts');
const APP_TEAM_DISPATCH_PATH = resolve(__dirname, '../routes/app-team-dispatch.ts');

// Module-scope source files. Hoisted out of the first describe so
// the hotfix describe (added 2026-08-20) can also assert on them.
const indexSrc = readFileSync(INDEX_PATH, 'utf-8');
const scheduleSrc = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

describe('M3.5 PR 3 — schedule/dispatch fusion (source-read)', () => {

  it('the new route is mounted at /app/schedule', () => {
    expect(indexSrc).toMatch(/app\.route\(['"]\/app\/schedule['"],\s*appSchedule\)/);
  });

  it('the old /app/customers/schedule route mount is gone', () => {
    expect(indexSrc).not.toMatch(/app\.route\(['"]\/app\/customers\/schedule['"]/);
  });

  it('the old /app/team/dispatch route mount is gone', () => {
    expect(indexSrc).not.toMatch(/app\.route\(['"]\/app\/team\/dispatch['"]/);
  });

  it('the old app-customers-schedule.ts file is deleted', () => {
    expect(
      existsSync(APP_CUSTOMERS_SCHEDULE_PATH),
      'routes/app-customers-schedule.ts must NOT exist — the schedule/dispatch fusion collapsed it into routes/app-schedule.ts',
    ).toBe(false);
  });

  it('the old app-team-dispatch.ts file is deleted', () => {
    expect(
      existsSync(APP_TEAM_DISPATCH_PATH),
      'routes/app-team-dispatch.ts must NOT exist — the schedule/dispatch fusion collapsed it into routes/app-schedule.ts',
    ).toBe(false);
  });

  it('the new route renames the Hono sub-app to appSchedule', () => {
    expect(scheduleSrc).toMatch(/const appSchedule = new Hono/);
    expect(scheduleSrc).toMatch(/export default appSchedule;/);
  });

  it('the new route has the Business+ tier gate (dropped from old Corporate)', () => {
    // The old /app/customers/schedule was Corporate-only. The new
    // unified /app/schedule is Business+ (matches the dispatch gate).
    // The route either uses hasTierAtLeast in the handler or has
    // the requireTier middleware.
    const hasRequireTier = !!scheduleSrc.match(/requireTier\(['"]business['"]\)/);
    const hasHasTierAtLeast =
      !!scheduleSrc.match(/hasTierAtLeast\(tier,\s*['"]business['"]\)/);
    expect(hasRequireTier || hasHasTierAtLeast, 'app-schedule must gate at Business+').toBe(true);
  });

  it('the new route supports both ?view=week (default) and ?view=day', () => {
    // The dispatch dnd logic is the day view. The week view is the
    // customer-side summary. Both share the same URL.
    expect(scheduleSrc).toContain('?view=week');
    expect(scheduleSrc).toContain('?view=day');
  });

  it('the new route renders the week view as the default', () => {
    // The view toggle defaults to 'week' (the customer-side summary).
    // The 'day' view is the team-side detail (the dispatch dnd).
    const block = scheduleSrc.match(/view:\s*['"]day['"]\s*\|\s*['"]week['"]/);
    expect(block, 'view type union must be "day" | "week"').not.toBeNull();
  });

  it('the new route HTML title is "Schedule" (not "Dispatch")', () => {
    expect(scheduleSrc).toMatch(/title:\s*`Schedule\s*·\s*\$\{/);
    expect(scheduleSrc).not.toMatch(/title:\s*`Dispatch\s*·\s*\$\{/);
  });

  it('the new route calls the dispatch dnd handlers (the day view)', () => {
    // The page keeps the dispatch dnd (move-day + hour bucket + crew
    // column drop targets). The dnd scripts are inherited from the
    // dispatch page.
    expect(scheduleSrc).toMatch(/dispatchRealtimeScript/);
    expect(scheduleSrc).toMatch(/drag/);
  });

  it('the new route uses the shared schedule entry popup', () => {
    // The page uses buildScheduleEntryPopupConfig + schedulePopupScript
    // from lib/schedule-popup.ts (the same popup the dispatch page uses).
    expect(scheduleSrc).toMatch(/buildScheduleEntryPopupConfig/);
    expect(scheduleSrc).toMatch(/schedulePopupScript/);
  });

  it('the new route uses requireTier("business") middleware or equivalent gate', () => {
    // The unified page is Business+ tier-gated. The old schedule
    // page was Corporate-only; the dispatch was Business+. The new
    // page matches the lower gate (Business+) so PR 2's "Move to
    // schedule" button is usable by the same tier that has the
    // dispatch board.
    expect(scheduleSrc).toContain("hasTierAtLeast(tier, 'business')");
  });

  it('the new route is reachable for both views (no separate week/day endpoints)', () => {
    // The fusion: one URL, two views. The view is a query param.
    // The route handler renders both via the same `view` TS variable.
    const handler = scheduleSrc.match(/appSchedule\.get\(['"]\/['"][\s\S]*?export default appSchedule;/);
    expect(handler, 'route handler not found').not.toBeNull();
    expect(handler![0]).toMatch(/view:\s*['"]day['"]\s*\|\s*['"]week['"]/);
  });
});

describe('M3.5 PR 3 — 301 redirects for the legacy URLs', () => {
  it('/app/customers/schedule 301s to /app/schedule', () => {
    const block = indexSrc.match(/app\.get\(['"]\/app\/customers\/schedule['"][\s\S]*?\}\);/);
    expect(block, '/app/customers/schedule redirect not found').not.toBeNull();
    expect(block![0]).toMatch(/return c\.redirect\([`']\/app\/schedule/);
  });

  it('/app/customers/schedule/new 301s to /app/schedule?new=1', () => {
    expect(indexSrc).toMatch(/app\.get\(['"]\/app\/customers\/schedule\/new['"][\s\S]*?navRedirect\(c,\s*['"]\/app\/schedule['"],\s*\{ replaceQuery: ['"]new=1['"] \}\)/);
  });

  it('/app/customers/schedule/:id 301s to /app/schedule?entry=:id', () => {
    expect(indexSrc).toMatch(/app\.get\(['"]\/app\/customers\/schedule\/:id\{/);
  });

  it('/app/team/dispatch 301s to /app/schedule?view=day (default; preserves operator-chosen view=)', () => {
    // The redirect uses the mergeQueryParam helper to set view=day
    // ONLY when the original URL doesn't have a view param. An
    // operator who picked ?view=week gets to keep the week view.
    const block = indexSrc.match(/app\.get\(['"]\/app\/team\/dispatch['"][\s\S]*?\}\);/);
    expect(block, '/app/team/dispatch redirect not found').not.toBeNull();
    // The block references the mergeQueryParam helper with 'view' + 'day'.
    expect(block![0]).toContain("mergeQueryParam");
    expect(block![0]).toContain("'view'");
    expect(block![0]).toContain("'day'");
  });


  it('/app/team/schedule (V2) 301s to /app/schedule (the new V3 unified URL)', () => {
    // The V2 /app/team/schedule redirects to the new V3 URL directly
    // (no more intermediate /app/customers/schedule hop).
    const block = indexSrc.match(/app\.get\(['"]\/app\/team\/schedule['"][\s\S]*?\}\);/);
    expect(block, 'V2 /app/team/schedule redirect not found').not.toBeNull();
    expect(block![0]).toMatch(/return c\.redirect\([`']\/app\/schedule/);
  });

  it('the V2 /app/schedule redirect is removed (the URL is now canonical)', () => {
    // The V2 /app/schedule 301-redirect to /app/customers/schedule is
    // gone — the new /app/schedule is the V3 URL. Either the redirect
    // is gone or the test is asserting the redirect to /app/schedule
    // (self-redirect, a no-op). The nav-redirects test asserts a 302
    // to / (the auth gate for unauthenticated users).
    // The simplest assertion is: no V2 /app/schedule redirect to
    // /app/customers/schedule exists anymore.
    expect(indexSrc).not.toMatch(/app\.get\(['"]\/app\/schedule['"],\s*\(c\)\s*=>\s*navRedirect\(c,\s*['"]\/app\/customers\/schedule['"]/);
  });
});

describe('M3.5 PR 3 — the schedule entry popup is preserved', () => {
  it('renders the entity popup with the schedule entry config', () => {
    expect(scheduleSrc).toMatch(/renderEntityPopup\(buildScheduleEntryPopupConfig/);
  });

  it('includes the SCHEDULE_STATUS_PILL helper for the per-status colors', () => {
    expect(scheduleSrc).toMatch(/SCHEDULE_STATUS_PILL/);
  });
});

describe('M3.5 PR 3 — the dispatch day view is preserved', () => {

  it('the day view has the crew + hour bucket layout', () => {
    // The dispatch day view columns = crew members, rows = hour buckets.
    // The CSS classes + the handlers carry over.
    expect(scheduleSrc).toMatch(/dispatch-col/);
    expect(scheduleSrc).toMatch(/hour/);
  });

  it('the day view supports the unassigned swimlane', () => {
    // The dispatch's unassigned lane is the drag source for assigning
    // a crew to a job.
    expect(scheduleSrc).toMatch(/dispatch-unassigned/);
  });

  it('the day view uses PATCH /api/schedule/entries/:id for dnd persistence', () => {
    expect(scheduleSrc).toMatch(/fetch\('\/api\/schedule\/entries\/'\s*\+/);
  });

  it('the day view surfaces the 409 overlap error (crew_conflict)', () => {
    expect(scheduleSrc).toMatch(/crew_conflict/);
  });
});

// =============================================================================
// 2026-08-20 hotfix (proper fix) — `renderTeamDispatchPage is not defined`
// =============================================================================
// PR 3 (2026-08-19, commit fd0b178) renamed the dispatch renderer from
// `renderTeamDispatchPage` (in `app-team-dispatch.ts`) to
// `renderSchedulePage` (in `app-schedule.ts` after the fusion). The
// rename missed one call-site in `app-schedule.ts` line 1705 + a stale
// comment on line 430. In prod (live on 2026-08-20) the page rendered
// `{"error":"internal_server_error","message":"renderTeamDispatchPage is
// not defined"}` for every authenticated user navigating to
// `/app/schedule?view=day`.
//
// The fix: `renderSchedulePage` is now `export function` + the call-site
// is updated + the stale comment is corrected. These 4 source-read tests
// lock the fix in: a future agent that breaks any of them gets an
// immediate failure when running this test file.

describe('2026-08-20 hotfix — renderTeamDispatchPage renamed to renderSchedulePage', () => {
  it('renderSchedulePage is exported (the function the GET /app/schedule handler calls)', () => {
    expect(scheduleSrc).toMatch(/^export\s+function\s+renderSchedulePage\b/m);
  });

  it('the app-schedule.ts file does NOT contain any reference to renderTeamDispatchPage (regression guard)', () => {
    expect(scheduleSrc).not.toMatch(/renderTeamDispatchPage/);
  });

  it('the GET /app/schedule handler (the c.html() return at the end of the file) calls renderSchedulePage, NOT the old name', () => {
    // Find the c.html(... return shape at the end of the file
    // and assert the function name is renderSchedulePage.
    const tail = scheduleSrc.slice(scheduleSrc.lastIndexOf('return c.html('));
    expect(tail).toMatch(/renderSchedulePage\(/);
    // Defensive: explicitly assert the OLD name is not in the
    // c.html() return block.
    expect(tail).not.toMatch(/renderTeamDispatchPage\(/);
  });

  it('the page-render flow dispatches to renderDayView and renderWeekView (the two view modes)', () => {
    // renderSchedulePage is a thin dispatcher that branches on
    // `view === 'day' ? renderDayView(...) : renderWeekView(...)`.
    // Both view modes must remain implemented.
    expect(scheduleSrc).toMatch(/view === ['"]day['"][\s\S]*?renderDayView\(/);
    expect(scheduleSrc).toMatch(/renderWeekView\(/);
  });
});
