/**
 * v2 M3.5 (2026-08-20) — Weekly customer-schedule view SHAPE TESTS.
 *
 * Per archive/IA-V3.md §3.2 + §9.5 PR-C (the canonical V3 PR-C), the customer
 * schedule page is a day-grouped grid: **columns = days** (Mon–Sun,
 * 7 columns for the default week), **cells = stacked entry cards**.
 * There are NO crew columns on this surface — crew assignment is the
 * day-view (team dispatch) surface's job.
 *
 * The M3.5 PR 3 schedule/dispatch fusion (commit fd0b178 on 2026-08-19)
 * collapsed the two V3 surfaces into ONE page at /app/schedule with
 * ?view=week vs ?view=day, but the WEEK renderer it shipped was
 * shaped like the dispatch view (rows = days, columns = crews). That
 * shape is wrong per the canonical V3 IA-V3 spec and per the user
 * direction 2026-08-20 ("the customer schedule page shows a weekly
 * view of customer JOBS").
 *
 * The 2026-08-20 fix REBUILT the week renderer to the customer-grouped
 * shape. These source-read tests lock the shape in: a future agent
 * that re-introduces crew-grouped columns on the week view trips
 * immediate failures.
 *
 * Coverage:
 *   - renderWeekView signature + comment block (asserts the
 *     customer-grouped commit intent is in the file's docblock)
 *   - Week view uses `grid-template-columns: repeat(7, ...)` not
 *     `120px repeat(N, ...)` (the dispatch view's crew-grid pattern)
 *   - Week view renders entry cards with the customer attributes
 *     (buildingName, crewName) — not crew-column headers
 *   - Week view's drag-and-drop script (weekDragDropScript) POSTs to
 *     PATCH /api/schedule/entries/:id (the entry-reschedule endpoint)
 *   - Week view's day-header DOM is data-entity-week-day="YYYY-MM-DD"
 *     (so dnd can find the column by day anchor)
 *   - The week view's IFFE has the `__tidy_week_dnd__` double-bind guard
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const APP_SCHEDULE = resolve(__dirname, '../routes/app-schedule.ts');
const APP_SCHEDULE_SRC = readFileSync(APP_SCHEDULE, 'utf-8');

describe('M3.5 §1.6 (rebuilt 2026-08-20) — week view is CUSTOMER-grouped, not crew-grouped', () => {
  it('the week view commits to the customer-grouped shape in its leading comment', () => {
    // The new renderWeekView opens with a comment that says "the
    // V3 week view is CUSTOMER-GROUPED (columns = days, cells =
    // stacked entry cards). NO crew columns."
    expect(APP_SCHEDULE_SRC).toMatch(
      /V3 week view is CUSTOMER-GROUPED[\s\S]{0,120}NO crew columns/
    );
  });

  it('the week view CSS is 7-column days (not N-column crews)', () => {
    // The customer-week grid uses grid-template-columns: repeat(7, ...).
    // The dispatch view uses grid-template-columns: 64px repeat(<n>, ...) or
    // 120px repeat(<n>, ...) per the previous M3.5 PR 3 dispatch code.
    // Assert the WEEK view's CSS uses the 7-day repeat.
    expect(APP_SCHEDULE_SRC).toMatch(
      /\.week-grid\s*\{[\s\S]{0,300}grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\)/
    );
  });

  it('the week view does NOT use dispatch-style 64px-or-120px + N-crews grid', () => {
    // The previous M3.5 PR 3 dispatch code used patterns like
    //   grid-template-columns: `64px ${crewMembers.map(...).join(' ')}`
    //   grid-template-columns: `120px repeat(${crewMembers.length}, ...)`
    // for the dispatch view. The week view must NOT introduce either
    // pattern with crewMembers as the repeat variable.
    expect(APP_SCHEDULE_SRC).not.toMatch(
      /grid-template-columns:[^;]*crewMembers\.map[^;]+repeat/
    );
    expect(APP_SCHEDULE_SRC).not.toMatch(/grid-template-columns:[^;]*`64px \$\{crewMembers/);
  });

  it('the week view renders entry cards with buildingName + crewName (the card payload)', () => {
    // The week view's entry-card template uses the customer-week
    // payload schema: buildingId, buildingName, crewUserId, crewName,
    // startAt, endAt. Same shape as the dispatch view's entry-card
    // payload (because both views render schedule_entries rows), but
    // key signal: the WEEK view's entry-card has the
    // `data-entity-week-day` ancestor OR is identifiable via the
    // `week-entry-card` class.
    expect(APP_SCHEDULE_SRC).toMatch(/class="week-entry-card/);
  });

  it('the week view day columns carry the YYYY-MM-DD anchor as data-entity-week-day', () => {
    // The drag-and-drop needs the day anchor on the column to know
    // what date the card dropped on. The week renderer sets it.
    expect(APP_SCHEDULE_SRC).toMatch(
      /data-entity-week-day="\$\{escapeAttr\(isoDateUtc\(date\.getTime\(\)\)\)\}"/
    );
  });

  it('the week view drag-and-drop script (weekDragDropScript) exists and double-binds safely', () => {
    // The week view owns its dnd — it's separate from dispatchDragDropScript
    // (day view) so the two scripts don't fight each other on a single
    // page that includes both. The IIFE guards on window.__tidy_week_dnd__.
    expect(APP_SCHEDULE_SRC).toMatch(/function weekDragDropScript\(\)/);
    expect(APP_SCHEDULE_SRC).toMatch(/window\.__tidy_week_dnd__\s*=\s*1/);
  });

  it('the week dnd PATCHes /api/schedule/entries/:id (the entry-reschedule endpoint from M3.5 PR 4)', () => {
    // Drop a card on another day → PATCH the entry with the new start_at
    // (preserves duration). This is the canonical /api/schedule/entries/:id
    // PATCH endpoint. It returns 409 on overlap (Q8 hard block); the
    // client toasts the server message + reloads on non-2xx.
    expect(APP_SCHEDULE_SRC).toMatch(
      /fetch\(['"]\/api\/schedule\/entries\/['"] \+ encodeURIComponent\(entryId\)/
    );
    expect(APP_SCHEDULE_SRC).toMatch(/start_at\s*:\s*newStart/);
    expect(APP_SCHEDULE_SRC).toMatch(/end_at\s*:\s*newEnd/);
  });

  it('the week view preserves time-of-day on drop (per M3.5 PR 4 + future polish 12.2)', () => {
    // When you drag a 14:30 Tue card to Wed, it lands at 14:30 Wed.
    // This is the canonical spec from M3.5 PR 4 (move-day preserves
    // time-of-day). The code reads the source hour/min from startMs and
    // adds it to the new dayMs.
    expect(APP_SCHEDULE_SRC).toMatch(
      /var srcHour\s*=\s*new Date\(startMs\)\.getUTCHours\(\)/
    );
    expect(APP_SCHEDULE_SRC).toMatch(
      /var srcMin\s*=\s*new Date\(startMs\)\.getUTCMinutes\(\)/
    );
    expect(APP_SCHEDULE_SRC).toMatch(
      /var newStart\s*=\s*dayMs\s*\+\s*srcHour/
    );
  });

  it('the week view client-side overlap check warns before PATCH (Q8 hard block fast-path)', () => {
    // Per M3.5 §1.2 + Q8: the cron + the dispatch dnd + the week dnd all
    // do a fast client-side overlap check on the same crewUserId. The
    // week view's dnd must too: same crewUserId + [start, end) intersect
    // = warn + confirm-or-revert.
    expect(APP_SCHEDULE_SRC).toMatch(/overlappingCard/);
    expect(APP_SCHEDULE_SRC).toMatch(/getAttribute\('data-entity-crewUserId'\)/);
  });

  it('the week view header has the day-of-week label + date number for the canonical V3 shape', () => {
    // The V3 canonical week view header is "Day Name" + "Day Date"
    // (e.g. "Tue" + "21") stacked, with a Today badge for the current
    // day. The code wires this in week-day-header / week-day-name +
    // week-day-date + the today badge.
    expect(APP_SCHEDULE_SRC).toMatch(/class="week-day-header"/);
    expect(APP_SCHEDULE_SRC).toMatch(/class="week-day-name">/);
    expect(APP_SCHEDULE_SRC).toMatch(/class="week-day-date">/);
  });

  it('the week view has a 7-day default window (no more crew column count parameter)', () => {
    // The weeks-multiplier extension (M3.5 future polish 12.1) ships
    // the weeks parameter for navigation, but the GRID is always 7-day
    // grid per the canonical V3 shape. Asserting the grid columns are
    // always exactly 7 prevents a future agent from shipping an N-crew
    // week view (the same dispatch codepath forbidden by bug 1).
    expect(APP_SCHEDULE_SRC).toMatch(/repeat\(7, minmax\(0, 1fr\)\)/);
  });
});
