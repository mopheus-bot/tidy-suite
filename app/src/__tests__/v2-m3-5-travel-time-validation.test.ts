/**
 * v2 M3.5 PR (2026-08-19) — travel-time + no-overlap validation.
 *
 * Per docs/M3.5-FIELD-OPS.md §1.2 + Q8 + Q9: the PATCH
 * /api/schedule/entries/:id route runs two checks:
 *   1. Overlap (hard 409 crew_conflict) — already existed pre-M3.5.
 *   2. Travel-time (soft warning, returned in the success response as
 *      `travelTimeWarning`) — added in M3.5 PR 4. The check uses
 *      Haversine (via lib/geo) + a 30 km/h urban average (via
 *      lib/travel-time). If the previous job's endAt + drive time
 *      exceeds the new startAt, the warning fires. The warning
 *      includes a `suggestedStartAt` for the "Push to next slot" action.
 *
 * The dispatch UI surfaces the warning as a toast with a click
 * handler that re-PATCHes with the suggested startAt. The trip-time
 * gap lines (Q9) render as thin lavender lines between consecutive
 * jobs in the same crew column on the day view.
 *
 * This test verifies the structure:
 *   1. The travel-time helper exists (lib/travel-time).
 *   2. The PATCH route imports the travel-time helpers.
 *   3. The PATCH route declares a travelTimeWarning var.
 *   4. The PATCH route runs the travel-time check after the overlap
 *      check (overlap is the hard block).
 *   5. The PATCH route emits the travelTimeWarning in the success
 *      response.
 *   6. The dispatch dnd JavaScript surfaces the warning (toast +
 *      Push to next slot handler).
 *   7. The day view renderer adds the gap lines (Q9 overlay).
 *   8. The day view CSS has the gap-line style.
 *   9. The buildings already have lat/lng columns (the geocode
 *      backfill cron is a separate M3.5 task).
 *   10. The overlap check + 409 crew_conflict is preserved (regression).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname is app/src/__tests__, so '../<path>' is the correct path.
const SCHEDULE_PATH = resolve(__dirname, '../routes/schedule.ts');
const APP_SCHEDULE_PATH = resolve(__dirname, '../routes/app-schedule.ts');
const TRAVEL_TIME_PATH = resolve(__dirname, '../lib/travel-time.ts');

describe('M3.5 PR 4 — travel-time helper (lib/travel-time.ts)', () => {
  const src = readFileSync(TRAVEL_TIME_PATH, 'utf-8');

  it('exports estimateDriveTimeMinutes with Haversine + 30 km/h urban default', () => {
    // The helper uses Haversine from lib/geo + the URBAN_SPEED_KMH
    // default (30 km/h, per M3.5 Q10 neighborhood estimate).
    expect(src).toMatch(/export function estimateDriveTimeMinutes/);
    expect(src).toContain("from './geo'");
    expect(src).toMatch(/export const URBAN_SPEED_KMH = 30/);
  });

  it('exports isTravelTimeConflict (the threshold check)', () => {
    expect(src).toMatch(/export function isTravelTimeConflict/);
  });

  it('exports suggestedNextSlotStart (the Push to next slot helper)', () => {
    expect(src).toMatch(/export function suggestedNextSlotStart/);
  });

  it('returns null when either building is missing lat/lng (geocode backfill not yet reached)', () => {
    expect(src).toContain('if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null');
  });

  it('rounds up (conservative — the warning says you would be X min late)', () => {
    expect(src).toContain('Math.ceil(minutes)');
  });
});

describe('M3.5 PR 4 — PATCH /api/schedule/entries/:id (routes/schedule.ts)', () => {
  const src = readFileSync(SCHEDULE_PATH, 'utf-8');

  it('imports the travel-time helpers', () => {
    expect(src).toContain("from '../lib/travel-time'");
    expect(src).toMatch(/import \{ estimateDriveTimeMinutes, isTravelTimeConflict, suggestedNextSlotStart \}/);
  });

  it('declares a travelTimeWarning variable at the right scope', () => {
    // The warning is stashed on a variable, then included in the
    // success response. The type is the INFERENCE:
    //   let travelTimeWarning: null | { ... } = null;
    // The initializer and the type annotation are what matter here
    // (see the TS18004 defense in v2-ts-fixup-2026-08-22.test.ts).
    // The declaration keyword itself is not pinned — `var` is banned
    // by the repo's own lint config.
    expect(src).toMatch(/(?:let|const) travelTimeWarning: null \| \{/);
    expect(src).toContain("previousEntryId: string");
    expect(src).toContain("suggestedStartAt: number");
  });

  it('runs the travel-time check after the overlap check (overlap is the hard block)', () => {
    // The overlap check returns 409 with error: 'crew_conflict'. The
    // travel-time check runs after that return (the next block in the
    // function). We anchor on the markers: the overlap return +
    // the travel-time block header + the previousEntryRows query.
    // The file has TWO mentions of 'travel-time validation' — the
    // first is in the import-doc comment (a one-line description of
    // the import), the second is the actual block. We skip the
    // first by searching from after the overlap return.
    expect(src).toContain("error: 'crew_conflict'");
    expect(src).toContain('previousEntryRows = await db');
    const overlapPos = src.indexOf("error: 'crew_conflict'");
    const travelPos = src.indexOf('travel-time validation', overlapPos);
    expect(
      travelPos > overlapPos,
      'travel-time block must come after the overlap return'
    ).toBe(true);
    // The previousEntryRows query must come AFTER the travel-time
    // block header (the block contains the query).
    const prevQueryPos = src.indexOf('previousEntryRows = await db', travelPos);
    expect(prevQueryPos > travelPos, 'previousEntryRows query must come after the travel-time block').toBe(true);
  });

  it('queries the previous entry for the same crew with the closest endAt < newStartAt', () => {
    expect(src).toMatch(/lt\(schema\.scheduleEntries\.endAt, new Date\(newStartAt\)\)/);
    expect(src).toMatch(/orderBy\(desc\(schema\.scheduleEntries\.endAt\)\)/);
  });

  it('excludes cancelled entries from the previous-job lookup', () => {
    expect(src).toMatch(/ne\(schema\.scheduleEntries\.status, 'cancelled'\)/);
  });

  it('includes the travelTimeWarning in the success response', () => {
    expect(src).toMatch(/return c\.json\(\s*\{[\s\S]*?ok: true,[\s\S]*?travelTimeWarning,[\s\S]*?\}\s*,\s*200\s*\)/);
  });

  it('the overlap 409 crew_conflict is preserved (regression guard)', () => {
    // The overlap check still returns 409 with the same error code.
    expect(src).toContain("error: 'crew_conflict'");
    expect(src).toContain('conflictEntryId: conflict.id');
  });

  it('the overlap query uses lt + gt for the two-range overlap test', () => {
    expect(src).toMatch(/lt\(schema\.scheduleEntries\.startAt, new Date\(newEndAt\)\)/);
    expect(src).toMatch(/gt\(schema\.scheduleEntries\.endAt, new Date\(newStartAt\)\)/);
  });
});

describe('M3.5 PR 4 — dispatch dnd surfacing the warning (routes/app-schedule.ts)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('persistDrop returns the travelTimeWarning from the response', () => {
    expect(src).toMatch(/travelTimeWarning: err\.travelTimeWarning \|\| null/);
  });

  it('handleDrop surfaces the warning as a toast before the reload', () => {
    // The handler shows a toast with the travel time + suggested start,
    // then waits 4s before reloading (gives the operator time to click
    // the Push to next slot action).
    expect(src).toMatch(/if \(res\.travelTimeWarning\)/);
    expect(src).toContain('Crew needs');
    expect(src).toContain('Suggested start:');
  });

  it('the toast has a click handler that re-PATCHes with suggestedStartAt', () => {
    expect(src).toMatch(/toastEl\.onclick = function/);
    expect(src).toContain('startAt: w.suggestedStartAt');
  });

  it('the click handler calls persistDrop with the new startAt + duration', () => {
    expect(src).toMatch(/persistDrop\(sourceData\.id, newBody\)/);
  });
});

describe('M3.5 PR 4 — Q9 gap lines on the day view (routes/app-schedule.ts)', () => {
  const src = readFileSync(APP_SCHEDULE_PATH, 'utf-8');

  it('the day view renders a .dispatch-gap-line per consecutive-entry pair', () => {
    // The renderer computes the gap (positive differences between
    // consecutive entries endAt + startAt) and emits a div per gap.
    expect(src).toContain('const gapLines');
    expect(src).toContain('y: number');
    expect(src).toContain('minutes: number');
    expect(src).toMatch(/div class="dispatch-gap-line"/);
  });

  it('the gap lines use the entry time math (endAt → top: <y>px)', () => {
    // The Y coordinate is computed from the previous entry endAt
    // (6am at top, 60px per hour).
    expect(src).toMatch(/const hour = new Date\(prevEnd\)\.getUTCHours\(\)/);
    expect(src).toMatch(/const yPx = Math\.max\(0, \(hour - 6\) \* 60 \+ minute\)/);
  });

  it('the gap lines render inside the dispatch-col-body', () => {
    // The gap lines are positioned absolutely inside the column body.
    // v0.10.22 (2026-08-20) — the inline gapLinesHtml expression was
    // factored into a renderGapLines() helper (used by both the
    // per-crew + legacy per-member column paths). The output is
    // identical: a sequence of div.dispatch-gap-line elements.
    expect(src).toMatch(/renderGapLines/);
    expect(src).toMatch(/<div class="dispatch-col-body">\s*\$\{/);
  });

  it('the gap-line CSS has the lavender 2px line + tooltip styling', () => {
    expect(src).toMatch(/\.dispatch-gap-line \{[^}]*background: rgba\(167, 139, 250/);
    expect(src).toMatch(/height: 2px/);
  });

  it('the gap-line tooltip shows the minutes', () => {
    expect(src).toMatch(/title="\$\{g\.minutes\} min between jobs"/);
  });

  it('the day view sorts entries by startAt before computing gaps', () => {
    // The colEntries is sorted before the gap computation so the
    // previous-entry lookup is the most recent predecessor.
    expect(src).toMatch(/\.slice\(\)\.sort\(\(a, b\) => a\.startAt - b\.startAt\)/);
  });
});

describe('M3.5 PR 4 — buildings already have lat/lng (regression guard)', () => {
  // The geocode backfill cron is per M3.5 §1.2 + §3.4 (CRITICAL
  // PATH). The schema migration is migration 0072. The buildings
  // table has lat + lng columns. The travel-time check uses them.
  const schemaSrc = readFileSync(resolve(__dirname, '../db/schema.ts'), 'utf-8');

  it('buildings has a lat real column', () => {
    expect(schemaSrc).toMatch(/lat: real\('lat'\)/);
  });

  it('buildings has a lng real column', () => {
    expect(schemaSrc).toMatch(/lng: real\('lng'\)/);
  });

  it('buildings has a geocoded_at timestamp column', () => {
    expect(schemaSrc).toMatch(/geocodedAt: integer\('geocoded_at'\)/);
  });

  it('there is a (M3.5) migration that adds these columns', () => {
    // Migration 0072 (per M3.5 §3.3): buildings.lat + lng + geocoded_at
    const ts = existsSync(resolve(__dirname, '../../migrations/0071_buildings_geocoded_at.sql'));
    expect(ts, '0071_buildings_geocoded_at.sql must exist').toBe(true);
  });
});
