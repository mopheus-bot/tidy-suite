/**
 * Customer-schedule page realtime mirror tests (2026-08-17).
 *
 * Per docs/SECURITY-POSTURE.md (spec — customer-schedule page
 * mirror): the customer-schedule page (`/app/customers/schedule`)
 * is the customer-side view of the same data as the dispatch
 * Board (`/app/team/dispatch`). Per the IA split (docs/DESIGN.md
 * ), a user on the customer-side view should
 * also see the pill flip on the entry card when an SP clocks in
 * or out — not just the office-side dispatch board.
 *
 * The wire (`flipEntryCardStatus` in
 * `lib/realtime-client.ts`) already queries
 * `[data-entity-card="scheduleEntry"][data-entity-id="<jobId>"]`
 * and updates the `.entry-pill` using the
 * `window.__scheduleStatusPill` global. The customer-schedule
 * page already renders cards with the same data-entity-card +
 * Data-entity-id + .entry-pill structure (per docs/DESIGN.md
 * Shared-popup contract). just needs to:
 *   1. Import `dispatchRealtimeScript` from `lib/realtime-client.ts`.
 *   2. Inline `<script>window.__scheduleStatusPill = ...;</script>`
 * BEFORE the `${dispatchRealtimeScript}` call (the
 *      order-matters rule).
 *   3. Render `${dispatchRealtimeScript}` in the page body.
 *
 * Test categories:
 *   1. Page handler — imports dispatchRealtimeScript from
 *      `lib/realtime-client`.
 *   2. Page handler — inlines the `window.__scheduleStatusPill`
 *      global with the full `SCHEDULE_STATUS_PILL` map
 *      (JSON.stringify of the constant).
 *   3. Page handler — mounts the global BEFORE the
 * DispatchRealtimeScript call (the order rule).
 *   4. Page handler — the dispatchRealtimeScript call is present
 *      in the body (after the schedulePopupScript + schedulePopupPageScript).
 *   5. dispatchRealtimeScript — the source still has the
 *      `flipEntryCardStatus` helper that queries
 *      `[data-entity-card="scheduleEntry"]` and updates the
 *      `.entry-pill` using `window.__scheduleStatusPill`
 * (no regression from the work).
 *
 * Per the spec, this file has ~6 source-read tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const CUSTOMERS_SCHEDULE_TS = readFileSync(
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
// Page handler — imports dispatchRealtimeScript from lib/realtime-client
// ============================================================================

describe('Customer-schedule page imports dispatchRealtimeScript', () => {
  it('the page handler imports dispatchRealtimeScript from lib/realtime-client', () => {
    expect(CUSTOMERS_SCHEDULE_TS).toMatch(
      /import\s*\{[^}]*dispatchRealtimeScript[^}]*\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('The page handler still imports SCHEDULE_STATUS_PILL (the pattern continues)', () => {
    expect(CUSTOMERS_SCHEDULE_TS).toMatch(
      /import\s*\{[^}]*SCHEDULE_STATUS_PILL[^}]*\}\s*from\s*['"]\.\.\/lib\/schedule-popup['"]/
    );
  });
});

// ============================================================================
// Page handler — inlines window.__scheduleStatusPill global
// ============================================================================

describe('Customer-schedule page inlines window.__scheduleStatusPill global', () => {
  it('the page body inlines window.__scheduleStatusPill via JSON.stringify(SCHEDULE_STATUS_PILL)', () => {
    expect(CUSTOMERS_SCHEDULE_TS).toMatch(
      /<script>\s*window\.__scheduleStatusPill\s*=\s*\$\{JSON\.stringify\(SCHEDULE_STATUS_PILL\)\};?\s*<\/script>/
    );
  });

  it('The inlined global is mounted BEFORE the dispatchRealtimeScript call (order rule)', () => {
    // The closeout locked the order: the global
    // must be defined BEFORE the dispatchRealtimeScript IIFE
    // runs. The IIFE reads window.__scheduleStatusPill in the
    // flipEntryCardStatus helper; if the global is undefined
    // when the helper runs, the pill color falls back to {}.
    const globalIdx = CUSTOMERS_SCHEDULE_TS.indexOf(
      'window.__scheduleStatusPill = ${JSON.stringify(SCHEDULE_STATUS_PILL)}'
    );
    const scriptCallIdx = CUSTOMERS_SCHEDULE_TS.indexOf(
      'dispatchRealtimeScript()'
    );
    expect(globalIdx).toBeGreaterThan(0);
    expect(scriptCallIdx).toBeGreaterThan(0);
    expect(globalIdx).toBeLessThan(scriptCallIdx);
  });
});

// ============================================================================
// Page handler — the dispatchRealtimeScript call is present
// ============================================================================

describe('Customer-schedule page renders dispatchRealtimeScript', () => {
  it('the body includes a ${dispatchRealtimeScript} call after the popup scripts', () => {
    // The order: schedulePopupScript + schedulePopupPageScript
    // come first (the shared popup), then the realtime wire
    // (which subscribes to /api/realtime/stream and updates the
    // card pills in place).
    const popupScriptIdx = CUSTOMERS_SCHEDULE_TS.indexOf('schedulePopupScript()');
    const popupPageScriptIdx = CUSTOMERS_SCHEDULE_TS.indexOf('schedulePopupPageScript(');
    const realtimeScriptIdx = CUSTOMERS_SCHEDULE_TS.indexOf('dispatchRealtimeScript()');
    expect(popupScriptIdx).toBeGreaterThan(0);
    expect(popupPageScriptIdx).toBeGreaterThan(0);
    expect(realtimeScriptIdx).toBeGreaterThan(0);
    expect(popupScriptIdx).toBeLessThan(realtimeScriptIdx);
    expect(popupPageScriptIdx).toBeLessThan(realtimeScriptIdx);
  });
});

// ============================================================================
// DispatchRealtimeScript — flipEntryCardStatus helper still in place
// ============================================================================
//
// The work reuses the flipEntryCardStatus helper.
// The customer-schedule cards have the same data-entity-card +
// data-entity-id + .entry-pill structure as the dispatch cards,
// so the helper Just Works. We assert the helper is still
// defined + still queries the right selector + still uses
// window.__scheduleStatusPill.

describe('DispatchRealtimeScript still has the flipEntryCardStatus helper', () => {
  it('dispatchRealtimeScript contains a flipEntryCardStatus function', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /function\s+flipEntryCardStatus\s*\(/
    );
  });

  it('flipEntryCardStatus queries [data-entity-card="scheduleEntry"][data-entity-id="..."]', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /\[data-entity-card="scheduleEntry"\]\[data-entity-id="'\s*\+\s*jobId/
    );
  });

  it('flipEntryCardStatus reads window.__scheduleStatusPill for the new pill colors', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /window\.__scheduleStatusPill\s*\|\|/
    );
  });

  it('flipEntryCardStatus is called from the crew_clock_in + crew_clock_out handlers', () => {
    // The wiring: on clock-in, flipEntryCardStatus(jobId, 'in_progress').
    // On clock-out, flipEntryCardStatus(jobId, 'completed').
    expect(REALTIME_CLIENT_TS).toMatch(
      /flipEntryCardStatus\s*\(\s*ev\.payload\.jobId\s*,\s*['"]in_progress['"]/
    );
    expect(REALTIME_CLIENT_TS).toMatch(
      /flipEntryCardStatus\s*\(\s*ev\.payload\.jobId\s*,\s*['"]completed['"]/
    );
  });
});

// ============================================================================
// SCHEDULE_STATUS_PILL — the palette constant is unchanged
// ============================================================================

describe('SCHEDULE_STATUS_PILL palette is unchanged (source still in lib/schedule-popup)', () => {
  it('SCHEDULE_STATUS_PILL has all 5 status keys (scheduled, in_progress, completed, skipped, cancelled)', () => {
    expect(SCHEDULE_POPUP_TS).toMatch(
      /SCHEDULE_STATUS_PILL[\s\S]*?=\s*\{[\s\S]*?scheduled[\s\S]*?in_progress[\s\S]*?completed[\s\S]*?skipped[\s\S]*?cancelled/
    );
  });
});
