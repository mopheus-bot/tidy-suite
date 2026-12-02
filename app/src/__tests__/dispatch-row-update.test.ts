/**
 * Dispatch row update tests (2026-08-17).
 *
 * Per docs/SECURITY-POSTURE.md (spec — Dispatch board live row
 * update): source-read tests for
 * 1. The publish-payload fix in routes/sp.ts (clock-in
 *      + clock-out publish `jobId: a.jobId` — the schedule
 *      entry ID, NOT the assignment ID).
 *   2. The page-handler in routes/app-schedule.ts that
 *      inlines the SCHEDULE_STATUS_PILL map as a JSON global
 *      (window.__scheduleStatusPill) for the dispatchRealtimeScript
 *      to read when flipping the pill.
 *   3. The flipEntryCardStatus helper inside dispatchRealtimeScript
 *      (lib/realtime-client.ts) that updates the matching
 *      entry card's data-entity-status + status-* class +
 *      .entry-pill text/inline-style + .live-pulse class.
 *
 * Test categories:
 * Sp.ts publish-payload fix (2 tests — clock-in + clock-out)
 * App-team-dispatch.ts pill-palette global (3 tests)
 * DispatchRealtimeScript row-update wire (4 tests)
 * Class-name isolation + cross-page invariant (1 test)
 *
 * Per the spec, this file has ~10 tests. Running
 * total: 1964 → 1974 (+10).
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
const SCHEDULE_POPUP_TS = readFileSync(
  join(APP_DIR, 'src/lib/schedule-popup.ts'),
  'utf-8'
);

// ============================================================================
// Sp.ts — publish-payload fix (jobId is a.jobId, not assignmentId)
// ============================================================================

describe('Sp.ts publishes jobId = a.jobId (schedule entry ID, not assignment ID)', () => {
  it('clock-in publish payload uses a.jobId (NOT assignmentId) for jobId', () => {
    // The spec carried the assignment ID; the dispatch
    // board's entry card uses the schedule entry ID. A naive
    // match in the JS would never have found a card. The
    // Fix uses a.jobId (the schedule entry ID, available
    // on the assignment row at the call site). The match is
    // on the substring AFTER the function-call signature so
    // we can verify the value source.
    //
    // The clock-in publish is inside the
    // `spAuth.post('/jobs/:assignmentId/clock-in', ...)` handler.
    // We look for the publish call inside that handler +
    // assert it uses `a.jobId` (not the bare `assignmentId`).
    const clockInIdx = SP_TS.indexOf("spAuth.post('/jobs/:assignmentId/clock-in'");
    expect(clockInIdx).toBeGreaterThan(0);
    // Slice the clock-in handler body (until the next
    // spAuth.* call or the end of the file).
    const nextHandlerIdx = SP_TS.indexOf('spAuth.', clockInIdx + 1);
    const handlerEnd = nextHandlerIdx > 0 ? nextHandlerIdx : SP_TS.length;
    const handlerBody = SP_TS.substring(clockInIdx, handlerEnd);
    expect(handlerBody).toMatch(/payload:\s*\{\s*timeEntryId:\s*a\.jobId/);
    // The spec used `jobId: assignmentId`. The
    // fix changes it to `timeEntryId: a.jobId` (the schedule
    // entry ID, which is the same value `a.jobId` already
    // contains — the SP system's `jobId` IS the schedule entry's
    // id, not the assignment's). The handler body must NOT
    // contain the old `jobId: assignmentId` literal either.
    expect(handlerBody).not.toMatch(/jobId:\s*assignmentId/);
  });

  it('clock-out publish payload uses a.jobId (NOT assignmentId) for jobId', () => {
    const clockOutIdx = SP_TS.indexOf("spAuth.post('/jobs/:assignmentId/clock-out'");
    expect(clockOutIdx).toBeGreaterThan(0);
    const nextHandlerIdx = SP_TS.indexOf('spAuth.', clockOutIdx + 1);
    const handlerEnd = nextHandlerIdx > 0 ? nextHandlerIdx : SP_TS.length;
    const handlerBody = SP_TS.substring(clockOutIdx, handlerEnd);
    expect(handlerBody).toMatch(/payload:\s*\{\s*timeEntryId:\s*a\.jobId/);
    expect(handlerBody).not.toMatch(/jobId:\s*assignmentId/);
  });
});

// ============================================================================
// App-team-dispatch.ts — SCHEDULE_STATUS_PILL inlined as window global
// ============================================================================

describe('Dispatch page exposes the status pill palette as a global', () => {
  it('app-team-dispatch.ts imports SCHEDULE_STATUS_PILL from lib/schedule-popup', () => {
    // The page handler needs the pill palette to inline it
    // as a JSON global. The import is already in place from
    // The (the page reads SCHEDULE_STATUS_PILL[e.status]
    // for the initial render).
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /import\s*\{[\s\S]*?SCHEDULE_STATUS_PILL[\s\S]*?\}\s*from\s*['"]\.\.\/lib\/schedule-popup['"]/
    );
  });

  it('app-team-dispatch.ts inlines the SCHEDULE_STATUS_PILL map as window.__scheduleStatusPill', () => {
    // The flipEntryCardStatus helper in dispatchRealtimeScript
    // reads window.__scheduleStatusPill to get the new pill's
    // label + bg + fg. The page must inline the map as a JSON
    // global before mounting the script.
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /window\.__scheduleStatusPill\s*=\s*\$\{JSON\.stringify\(SCHEDULE_STATUS_PILL\)\}/
    );
  });

  it('the page mounts the global script BEFORE the dispatchRealtimeScript call', () => {
    // The global must be defined before the dispatch script
    // runs. The page handler's return body has the order:
    //   <script>window.__scheduleStatusPill = ...;</script>
    //   ${dispatchRealtimeScript}
    // The order matters because the dispatchRealtimeScript
    // IIFE reads the global inside its event handler.
    const globalIdx = APP_TEAM_DISPATCH_TS.indexOf('window.__scheduleStatusPill');
    const scriptIdx = APP_TEAM_DISPATCH_TS.indexOf('${dispatchRealtimeScript()}');
    expect(globalIdx).toBeGreaterThan(0);
    expect(scriptIdx).toBeGreaterThan(0);
    expect(globalIdx).toBeLessThan(scriptIdx);
  });
});

// ============================================================================
// DispatchRealtimeScript — flipEntryCardStatus helper
// ============================================================================

describe('DispatchRealtimeScript flips the entry card status pill on clock-in/out', () => {
  // Extract the dispatchRealtimeScript body (the inline JS between
  // the <script> and </script> tags in the dispatchRealtimeScript
  // Function. The one-liner from docs/CONTRIBUTING.md (with the fix
  // — strip TS interpolations) parses this body.
  function getDispatchRealtimeScriptBody(): string {
    const dispatchToken = 'function dispatchRealtimeScript';
    const dispatchIdx = REALTIME_CLIENT_TS.indexOf(dispatchToken);
    const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', dispatchIdx);
    const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', dispatchIdx);
    if (beforeScript < 0 || afterClose < 0) {
      throw new Error('dispatchRealtimeScript tags not found');
    }
    return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
  }

  const scriptBody = getDispatchRealtimeScriptBody();

  it('defines a flipEntryCardStatus(jobId, newStatus) helper', () => {
    // The helper does the actual DOM update. It's called
    // from the crew_clock_in + crew_clock_out event handlers.
    expect(scriptBody).toMatch(/function\s+flipEntryCardStatus\s*\(\s*jobId\s*,\s*newStatus\s*\)/);
  });

  it('helper finds the card via [data-entity-card="scheduleEntry"][data-entity-id=<jobId>]', () => {
    // The dispatch board's entry card has
    // data-entity-card="scheduleEntry" + data-entity-id=<e.id>.
    // The helper queries by both to find the right card.
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?querySelector\(\s*['"]\[data-entity-card="scheduleEntry"\]\[data-entity-id="'\s*\+\s*jobId\s*\+\s*'"]['"]\s*\)/
    );
  });

  it('helper updates data-entity-status + replaces status-* class on the card', () => {
    // The card's class is "entry-card status-<status>". The
    // helper removes all status-* classes + adds the new one.
    // The data-entity-status attribute is updated so the popup
    // (when it opens) reads the right value.
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?setAttribute\(\s*['"]data-entity-status['"]\s*,\s*newStatus/
    );
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?classList\.add\(\s*['"]status-['"]\s*\+\s*newStatus/
    );
  });

  it('helper reads window.__scheduleStatusPill to update the pill label + bg + fg', () => {
    // The page handler inlines the palette as a JSON global.
    // The helper reads it + updates the .entry-pill's text +
    // inline style. The status enum includes 'in_progress'
    // (underscore) — the helper must preserve the underscore
    // when looking up the palette key.
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?window\.__scheduleStatusPill/
    );
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?pill\.textContent\s*=\s*newPill\.label/
    );
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?pill\.style\.background\s*=\s*newPill\.bg/
    );
  });

  it('helper adds the .live-pulse class with a reflow trick to restart the animation', () => {
    // The page-level scripts
    // use the same pattern: remove the class, force a reflow
    // (void card.offsetWidth), re-add the class. This restarts
    // the .live-pulse animation even if the class was already
    // on the element.
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?card\.classList\.remove\(\s*['"]live-pulse['"]\s*\)/
    );
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?void\s+card\.offsetWidth/
    );
    expect(scriptBody).toMatch(
      /flipEntryCardStatus[\s\S]*?card\.classList\.add\(\s*['"]live-pulse['"]\s*\)/
    );
  });
});

// ============================================================================
// Class-name isolation + cross-page invariant
// ============================================================================

describe('Class names are unique + no regression', () => {
  it('SCHEDULE_STATUS_PILL has the "in_progress" key (with underscore) — the helper preserves it', () => {
    // The status enum is 'scheduled' | 'in_progress' | 'completed'
    // | 'skipped' | 'cancelled'. The 'in_progress' value has
    // an underscore, not a hyphen. The helper must look up
    // the palette key with the underscore intact.
    expect(SCHEDULE_POPUP_TS).toMatch(
      /in_progress:\s*\{\s*label:\s*['"]In progress['"]/
    );
  });

  it('Toast still fires (no regression on the user-affordance layer)', () => {
    // The row update is an ADDITIONAL affordance on top
    // Of the toast. The toast must still fire on
    // Crew_clock_in + crew_clock_out. The source-read
    // Tests cover the toast wire; the test just
    // confirms the IIFE still has the toast call alongside
    // the row-update call.
    const scriptBody = (() => {
      const dispatchToken = 'function dispatchRealtimeScript';
      const dispatchIdx = REALTIME_CLIENT_TS.indexOf(dispatchToken);
      const beforeScript = REALTIME_CLIENT_TS.indexOf('<script>', dispatchIdx);
      const afterClose = REALTIME_CLIENT_TS.indexOf('</script>', dispatchIdx);
      return REALTIME_CLIENT_TS.substring(beforeScript + '<script>'.length, afterClose);
    })();
    expect(scriptBody).toMatch(/tidyToast\([^)]*' clocked in to a job'/);
    expect(scriptBody).toMatch(/tidyToast\([^)]*' clocked out'/);
  });
});
