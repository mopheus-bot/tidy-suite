/**
 * v2 M3.5 (2026-08-19) — Dispatch drag-and-drop source-read tests (PR #2).
 *
 * Per M3.5-FIELD-OPS.md §1.1 (drag-and-drop dispatch board):
 * source-read tests for
 *   1. The day view layout (6am-10pm hourly buckets, crew columns,
 *      unassigned swimlane).
 *   2. The drag-drop IIFE (vanilla JS, HTML5 native + touch shim).
 *   3. The PATCH /api/schedule/entries/:id overlap check (the
 *      hard 409 crew_conflict returned when the new crewUserId
 *      owns another schedule_entry that overlaps
 *      [startAt, endAt]).
 *   4. The PATCH handler's audit_log row + `schedule_entry_updated`
 *      realtime publish on success.
 *   5. The dispatchRealtimeScript's `schedule_entry_updated` handler
 *      (the live update for other dispatch viewers).
 *
 * v2 M3.5 (2026-08-19) — second pass. The first pass (deferred)
 * shipped the drag-drop standalone, before the M3.5 crew cap PR
 * shipped the size_override + dispatch/board endpoint. This
 * second pass merges the drag-drop onto the crew-cap PR: the
 * overlap check stays on crewUserId (the per-person column unit
 * is the current state of the dispatch page), the audit log
 * stays on `dispatch_updated`, and the realtime event
 * (`schedule_entry_updated`) carries the new `crewId` field.
 *
 * Test categories:
 *   §1. Day view layout (4 tests)
 *   §2. PATCH overlap check (5 tests)
 *   §3. PATCH audit log + realtime publish (4 tests)
 *   §4. PATCH crewId field (3 tests)
 *   §5. Day view dispatch page (5 tests)
 *   §6. dispatchRealtimeScript schedule_entry_updated (3 tests)
 *   §7. Tier gate (1 test)
 *
 * Total: 25 tests. Running total: 2555 → 2580.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const SCHEDULE_TS = readFileSync(join(APP_DIR, 'src/routes/schedule.ts'), 'utf-8');
const APP_TEAM_DISPATCH_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-schedule.ts'),
  'utf-8'
);
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const REALTIME_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime.ts'),
  'utf-8'
);
const API_CREWS_TS = readFileSync(join(APP_DIR, 'src/routes/api-crews.ts'), 'utf-8');

// ============================================================================
// §1. Day view layout
// ============================================================================

describe('M3.5 §1.1 — Day view layout (6am-10pm hourly buckets + crew columns)', () => {
  it('renders the week view as the default (the customer-side summary)', () => {
    // The route handler selects the day view when the view param
    // is 'day'. The default is the week view (the customer-side
    // summary), which is what the CUSTOMERS_SUBTABS Schedule subtab
    // (href: '/app/schedule') assumes. The day view is the team
    // dispatch surface, reached via /app/schedule?view=day.
    // The 2026-08-19 PR 3 had this inverted (defaulted to day),
    // which meant clicking Customers > Schedule landed on the
    // dispatch board instead of the customer-week view. The
    // 2026-08-20 fix flips it back to the week default.
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /const\s+view:\s*['"]day['"]\s*|\s*['"]week['"]\s*=\s*c\.req\.query\(['"]view['"]\)\s*===\s*['"]day['"]\s*\?\s*['"]day['"]\s*:\s*['"]week['"]/
    );
  });

  it('renders the 6am-10pm window as the day-view coverage (16 hourly buckets)', () => {
    // The day view covers the normal business hours. The
    // DAY_START_HOUR + DAY_END_HOUR constants are the source.
    expect(APP_TEAM_DISPATCH_TS).toMatch(/const DAY_START_HOUR\s*=\s*6/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/const DAY_END_HOUR\s*=\s*22/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/DAY_HOURS\s*=\s*DAY_END_HOUR\s*-\s*DAY_START_HOUR/);
  });

  it('renders the unassigned column (entries where crewId IS NULL) at the front of the day grid', () => {
    // v0.10.22 (2026-08-20) — the unassigned swimlane (a horizontal
    // row above the day grid) is gone. The unassigned is now its
    // own column at the FRONT of the grid (the first .dispatch-col
    // child). The .dispatch-col-unassigned class flags it; the
    // entry cards inside still carry the entry-card-unassigned
    // class for the dashed-border styling.
    // The source uses a template literal `dispatch-col-${col.kind}`
    // that the regex matches via the kind value.
    expect(APP_TEAM_DISPATCH_TS).toMatch(/class="dispatch-col dispatch-col-\$\{col\.kind\}"/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/dispatch-col-size-badge/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/entry-card-unassigned/);
  });

  it('renders the now-line indicator when viewing today', () => {
    // The "Now" indicator is a thin horizontal line at the current
    // time. Shown only when today is the selected day.
    expect(APP_TEAM_DISPATCH_TS).toMatch(/class="dispatch-now-line"/);
  });
});

// ============================================================================
// §2. PATCH overlap check
// ============================================================================

describe('M3.5 §1.2 — PATCH /api/schedule/entries/:id overlap check', () => {
  function getPatchHandlerBody(): string {
    const patchIdx = SCHEDULE_TS.indexOf("schedule.patch('/entries/:id'");
    const afterIdx = SCHEDULE_TS.indexOf('schedule.', patchIdx + 1);
    const handlerEnd = afterIdx > 0 ? afterIdx : SCHEDULE_TS.length;
    return SCHEDULE_TS.substring(patchIdx, handlerEnd);
  }

  const handlerBody = getPatchHandlerBody();

  it('queries for overlapping entries on the same crew_user_id', () => {
    // The overlap check finds any other schedule_entry for the
    // SAME crew_user_id that overlaps [startAt, endAt].
    expect(handlerBody).toMatch(
      /eq\(schema\.scheduleEntries\.crewUserId\s*,\s*newCrewUserId\)/
    );
  });

  it('excludes the entry being patched from the overlap query', () => {
    // The PATCH target is the one being updated; it can't
    // overlap itself. The query explicitly excludes it.
    expect(handlerBody).toMatch(
      /ne\(schema\.scheduleEntries\.id\s*,\s*id\)/
    );
  });

  it('uses the standard range-overlap SQL (start_at < newEnd AND end_at > newStart)', () => {
    // Two ranges [a0, a1] and [b0, b1] overlap iff a0 < b1 AND b0 < a1.
    expect(handlerBody).toMatch(
      /lt\(schema\.scheduleEntries\.startAt\s*,\s*new Date\(newEndAt\)\)/
    );
    expect(handlerBody).toMatch(
      /gt\(schema\.scheduleEntries\.endAt\s*,\s*new Date\(newStartAt\)\)/
    );
  });

  it('returns 409 with error: crew_conflict and the conflicting building + time', () => {
    // The 409 response is the dispatch page's toast trigger. The
    // shape must match what the JS reads: error, message,
    // conflictEntryId, conflictBuildingId, conflictStartAt,
    // conflictEndAt. The dispatch page's toast reads the message.
    expect(handlerBody).toMatch(/error:\s*['"]crew_conflict['"]/);
    expect(handlerBody).toMatch(/conflictEntryId:/);
    expect(handlerBody).toMatch(/conflictBuildingId:/);
    expect(handlerBody).toMatch(/conflictStartAt:/);
    expect(handlerBody).toMatch(/conflictEndAt:/);
    expect(handlerBody).toMatch(/c\.json\([\s\S]*?crew_conflict[\s\S]*?409\s*\)/);
  });

  it('excludes cancelled entries from the overlap check', () => {
    // A cancelled entry shouldn't block a new scheduling.
    expect(handlerBody).toMatch(
      /ne\(schema\.scheduleEntries\.status\s*,\s*['"]cancelled['"]\)/
    );
  });
});

// ============================================================================
// §3. PATCH audit log + realtime publish
// ============================================================================

describe('M3.5 §1.1 — PATCH /api/schedule/entries/:id writes audit_log + publishes schedule_entry_updated', () => {
  function getPatchHandlerBody(): string {
    const patchIdx = SCHEDULE_TS.indexOf("schedule.patch('/entries/:id'");
    const afterIdx = SCHEDULE_TS.indexOf('schedule.', patchIdx + 1);
    const handlerEnd = afterIdx > 0 ? afterIdx : SCHEDULE_TS.length;
    return SCHEDULE_TS.substring(patchIdx, handlerEnd);
  }

  const handlerBody = getPatchHandlerBody();

  it('imports publishRealtimeEvent from lib/realtime', () => {
    expect(SCHEDULE_TS).toMatch(
      /import\s*\{\s*publishRealtimeEvent\s*\}\s*from\s*['"]\.\.\/lib\/realtime['"]/
    );
  });

  it('writes an audit_log row on dispatch changes (action: dispatch_updated)', () => {
    expect(handlerBody).toMatch(
      /db\.insert\(schema\.auditLog\)\.values\(\{[\s\S]*?action:\s*['"]dispatch_updated['"]/
    );
    expect(handlerBody).toMatch(/targetType:\s*['"]schedule_entry['"]/);
  });

  it('publishes a schedule_entry_updated event with the new state', () => {
    expect(handlerBody).toMatch(
      /publishRealtimeEvent\([\s\S]*?type:\s*['"]schedule_entry_updated['"]/
    );
    expect(handlerBody).toMatch(/payload:\s*\{\s*entryId:/);
    expect(handlerBody).toMatch(/payload:\s*\{[\s\S]*?crewUserId:\s*newCrewUserId/);
    expect(handlerBody).toMatch(/payload:\s*\{[\s\S]*?startAt:\s*newStartAt/);
    // The new payload also includes crewId (the M3.5 crew-cap PR addition).
    expect(handlerBody).toMatch(/payload:\s*\{[\s\S]*?crewId:/);
  });

  it('only fires the audit + publish when something dispatch-relevant changed', () => {
    expect(handlerBody).toMatch(
      /if\s*\(\s*crewUserIdChanged\s*\|\|\s*startAtChanged\s*\|\|\s*endAtChanged\s*\|\|\s*crewIdChanged\s*\)/
    );
  });
});

// ============================================================================
// §4. PATCH crewId field (the "Unassigned" column drop)
// ============================================================================

describe('M3.5 — PATCH /api/schedule/entries/:id accepts crewId (nullable)', () => {
  function getPatchHandlerBody(): string {
    const patchIdx = SCHEDULE_TS.indexOf("schedule.patch('/entries/:id'");
    const afterIdx = SCHEDULE_TS.indexOf('schedule.', patchIdx + 1);
    const handlerEnd = afterIdx > 0 ? afterIdx : SCHEDULE_TS.length;
    return SCHEDULE_TS.substring(patchIdx, handlerEnd);
  }

  const handlerBody = getPatchHandlerBody();

  it('PatchEntryBody declares crewId as string | null (optional)', () => {
    expect(SCHEDULE_TS).toMatch(/crewId\?:\s*string\s*\|\s*null/);
  });

  it('validates the new crewId is in the org when set (not null)', () => {
    expect(handlerBody).toMatch(
      /crewIdChanged[\s\S]*?body\.crewId\s*!==\s*null\s*&&\s*body\.crewId\s*!==\s*undefined[\s\S]*?from\(schema\.crews\)/
    );
  });

  it('writes crewId to the UPDATE SET when present in the body', () => {
    expect(handlerBody).toMatch(
      /if\s*\(body\.crewId\s*!==\s*undefined\)\s*set\.crewId\s*=\s*body\.crewId/
    );
  });
});

// ============================================================================
// §5. Day view dispatch page
// ============================================================================

describe('M3.5 §1.1 — dispatch page ships the day view + drag-and-drop IIFE', () => {
  it('imports dispatchRealtimeScript from lib/realtime-client', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /import\s*\{[\s\S]*?dispatchRealtimeScript[\s\S]*?\}\s*from\s*['"]\.\.\/lib\/realtime-client['"]/
    );
  });

  it('ships the day-view branch (default; week view is ?view=week)', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(/function\s+renderDayView\s*\(/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/function\s+renderWeekView\s*\(/);
  });

  it('renders the unassigned column + per-crew columns (the crews-as-columns layout)', () => {
    // v0.10.22 (2026-08-20) — the columns switched from per-member
    // (one column per crew member) to per-crew (one column per crew
    // + one unassigned column at the front). Each column carries
    // both data-entity-crewId (the actual crew row id for the new
    // shape) and data-entity-crewUserId (the lead user id, kept
    // for backwards compat with the legacy optimize-button JS).
    // The source uses a template literal `dispatch-col-${col.kind}`
    // that the regex matches via the kind value.
    expect(APP_TEAM_DISPATCH_TS).toMatch(/class="dispatch-col dispatch-col-\$\{col\.kind\}"/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/data-entity-crewId/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/data-entity-crewUserId/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/data-drop-target="1"/);
    // The crews-as-columns header template includes the member
    // chip row (dispatch-col-member-chip + the lead ★ marker).
    expect(APP_TEAM_DISPATCH_TS).toMatch(/dispatch-col-member-chip/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/is-lead/);
  });

  it('ships the dispatchDragDropScript() inline IIFE with HTML5 native DnD + touch shim', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(/function\s+dispatchDragDropScript\s*\(/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/addEventListener\(['"]dragstart['"]/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/addEventListener\(['"]dragover['"]/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/addEventListener\(['"]drop['"]/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/addEventListener\(['"]touchstart['"]/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/addEventListener\(['"]touchend['"]/);
  });

  it('drag-and-drop POSTs to PATCH /api/schedule/entries/:id with crewUserId + startAt + endAt', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(
      /fetch\(['"]\/api\/schedule\/entries\/['"]\s*\+\s*encodeURIComponent\(/
    );
    expect(APP_TEAM_DISPATCH_TS).toMatch(/crewUserId:\s*drop\.crewUserId/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/startAt:\s*newStartAt/);
    expect(APP_TEAM_DISPATCH_TS).toMatch(/endAt:\s*newEndAt/);
  });
});

// ============================================================================
// §6. dispatchRealtimeScript — schedule_entry_updated
// ============================================================================

describe('M3.5 — dispatchRealtimeScript handles schedule_entry_updated (live reload)', () => {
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

  it('handles schedule_entry_updated with a debounced reload', () => {
    expect(scriptBody).toMatch(
      /ev\.type\s*===\s*['"]schedule_entry_updated['"]/
    );
    expect(scriptBody).toMatch(/window\.location\.reload\(\)/);
  });

  it('debounces multiple events into one reload (400ms)', () => {
    expect(scriptBody).toMatch(/window\.__dispatchDebounceTimer/);
    expect(scriptBody).toMatch(/setTimeout\([\s\S]*?window\.location\.reload\(\)[\s\S]*?400\s*\)/);
  });

  it('still fires the H5.2 + H5.2.1 row update on clock-in/out (no regression)', () => {
    expect(scriptBody).toMatch(/flipEntryCardStatus\([^)]*'in_progress'\s*\)/);
    expect(scriptBody).toMatch(/flipEntryCardStatus\([^)]*'completed'\s*\)/);
  });
});

// ============================================================================
// §7. Tier gate + Realtime integration
// ============================================================================

describe('M3.5 — schedule API tier gate is business+ (per TIER-AUDIT §3.2)', () => {
  it('the schedule router uses requireTier("business") on the path', () => {
    expect(SCHEDULE_TS).toMatch(/schedule\.use\(\s*['"]\*['"]\s*,\s*requireAuth\s*,\s*requireTier\(\s*['"]business['"]\s*\)\s*\)/);
  });

  it('the dispatch page route also gates on business+', () => {
    expect(APP_TEAM_DISPATCH_TS).toMatch(/hasTierAtLeast\(\s*tier\s*,\s*['"]business['"]\s*\)/);
  });

  it('RealtimeEventType includes schedule_entry_updated (the dispatch live update event)', () => {
    expect(REALTIME_TS).toMatch(/['"]schedule_entry_updated['"]/);
  });

  it('RealtimeEventType still includes the existing H5.2 + H5.3 + H5.6 event types (no regression)', () => {
    // The 10 previously-existing event types are still present.
    // Adding schedule_entry_updated to the union is additive; the
    // helpers (useRealtime, publishRealtimeEvent) handle the new
    // event type generically.
    expect(REALTIME_TS).toMatch(/['"]crew_clock_in['"]/);
    expect(REALTIME_TS).toMatch(/['"]crew_clock_out['"]/);
    expect(REALTIME_TS).toMatch(/['"]bid_created['"]/);
    expect(REALTIME_TS).toMatch(/['"]bid_status_changed['"]/);
    expect(REALTIME_TS).toMatch(/['"]crew_member_added['"]/);
    expect(REALTIME_TS).toMatch(/['"]crew_member_removed['"]/);
    expect(REALTIME_TS).toMatch(/['"]notification_created['"]/);
  });

  it('the dispatch/board endpoint (PR #1) is NOT touched by the drag-drop PR', () => {
    // The dispatch page still uses the legacy direct D1 queries
    // for the day-view rendering. The dispatch/board endpoint
    // is available for a future refactor that moves the dispatch
    // page to a single roundtrip. (The "crews as columns" view is
    // the natural next refactor; deferred until the crew entity
    // UX is shipped.)
    expect(API_CREWS_TS).toMatch(/crewsApi\.get\(['"]\/dispatch\/board['"]/);
    expect(APP_TEAM_DISPATCH_TS).not.toMatch(/api\/crews\/dispatch\/board/);
  });
});
