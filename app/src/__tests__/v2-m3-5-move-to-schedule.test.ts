/**
 * v2 M3.5 PR 2 (2026-08-19) — Move to schedule lock-in tests.
 *
 * Per docs/M3.5-FIELD-OPS.md §6 (PR 2) + the 2026-08-19 user
 * direction: won bids get a "Move to schedule" button that converts
 * the prospect to a customer + auto-creates the contract + creates a
 * `schedule_entries` row. The popup body renders an inline
 * date/time/duration form. The route is gated to Business+ tier
 * (matches the schedule + dispatch tier gates).
 *
 * This test verifies the structure:
 *   1. The new route POST /api/bids/:id/schedule is wired in
 *      routes/bids.ts.
 *   2. The route calls convertProspectToCustomer with the wonBidId
 *      flag (the auto-convert path that also creates the contract).
 *   3. The route creates a schedule_entries row with the operator
 *      as the lead (crewUserId = user.id).
 *   4. The route is tier-gated to Business+ (the dispatch + schedule
 *      tier gates).
 *   5. The bid popup body has the new "Move to schedule" button
 *      (won only).
 *   6. The bid popup body has the inline form section with the
 *      startAt + endAt fields.
 *   7. The bid-state-aware visibility matrix in app-bids-pipeline.ts
 *      shows the button on won only.
 *   8. The bid-state-aware visibility matrix in app-bids.ts shows
 *      the button on won only.
 *   9. The dispatcher table in app-bids-pipeline.ts routes
 *      popup-move-to-schedule to the new handler.
 *   10. The dispatcher table in app-bids.ts routes popup-move-to-schedule
 *       to the new handler.
 *   11. The handler function exists in both pages.
 *   12. The route validates the window (endAt > startAt) + 24h max.
 *
 * Pattern: source-read (grep the source files). Runtime behavior
 * is exercised by the migration smoke test + the verify scripts
 * (the route is POST-validated by the verify-h7c-full.cjs
 * live-verify once PR 2 deploys).
 *
 * Lock-in: a future refactor that drops the route, the button,
 * the form, or breaks the visibility matrix fails this test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const APP_DIR = resolve(__dirname, '..', '..');
// __dirname is app/src/__tests__, so '../routes/<file>' is the correct path.
const BIDS_TS_PATH = resolve(__dirname, '../routes/bids.ts');
const BID_POPUP_BODY_PATH = resolve(__dirname, '../lib/bid-popup.ts');
const APP_BIDS_PIPELINE_PATH = resolve(__dirname, '../routes/app-bids-pipeline.ts');
const APP_BIDS_PATH = resolve(__dirname, '../routes/app-bids.ts');

describe('M3.5 PR 2 — POST /api/bids/:id/schedule route (source-read)', () => {
  const src = readFileSync(BIDS_TS_PATH, 'utf-8');

  it('the route is registered with requireTier("business")', () => {
    // The route is gated to Business+ (matches the dispatch + schedule
    // tier gates per TIER-AUDIT.md Row 21).
    expect(src).toMatch(/bids\.post\(['"][^']+schedule['"], requireTier\(['"]business['"]\)/);
  });

  it('the route calls convertProspectToCustomer with wonBidId', () => {
    // The auto-convert path (wonBidId set) also auto-creates the
    // contract per V2-M1 PR4.4. The route must pass the bid's id
    // as the wonBidId so the contract is created.
    expect(src).toMatch(/bids\.post\(['"][^']+schedule['"]/);
    expect(src).toMatch(/convertProspectToCustomer\(/);
    expect(src).toMatch(/wonBidId:\s*bid\.id/);
  });

  it('the route creates a schedule_entries row', () => {
    expect(src).toMatch(/bids\.post\(['"][^']+schedule['"]/);
    expect(src).toMatch(/db\.insert\(schema\.scheduleEntries\)/);
    expect(src).toMatch(/buildingId:\s*bid\.buildingId/);
    // The operator becomes the lead by default (the dispatch dnd
    // reassigns via the same PATCH /api/schedule/entries/:id).
    expect(src).toMatch(/crewUserId:\s*user\.id/);
    expect(src).toMatch(/status:\s*['"]scheduled['"]/);
  });

  it('the route validates the window (endAt > startAt) and 24h max', () => {
    const block = src.match(/function validateScheduleBody[\s\S]*?\n\}/);
    expect(block, 'validateScheduleBody not found').not.toBeNull();
    expect(block![0]).toMatch(/endAt must be after startAt/);
    expect(block![0]).toMatch(/24h of startAt/);
  });

  it('the route returns 400 not_won on non-won bids', () => {
    expect(src).toMatch(/Only won bids can be moved to the schedule/);
    expect(src).toMatch(/\{ error: ['"]not_won['"]/);
  });

  it('the route returns 400 no_building when the bid has no buildingId', () => {
    expect(src).toMatch(/Add a building to the bid before scheduling/);
    expect(src).toMatch(/\{ error: ['"]no_building['"]/);
  });
});

describe('M3.5 PR 2 — bid popup body has the new button + form (source-read)', () => {
  const body = readFileSync(BID_POPUP_BODY_PATH, 'utf-8');

  it('renders the Move to schedule button (won only)', () => {
    expect(body).toMatch(/data-action="popup-move-to-schedule" hidden>Move to schedule/);
  });

  it('renders the inline form with startAt + endAt fields', () => {
    expect(body).toMatch(/data-action="popup-move-to-schedule-form"/);
    expect(body).toMatch(/data-entity-field="startAt"/);
    expect(body).toMatch(/data-entity-field="endAt"/);
    expect(body).toMatch(/type="datetime-local"/);
  });

  it('the form has the submit button', () => {
    expect(body).toMatch(/data-action="popup-move-to-schedule-submit"/);
  });
});

describe('M3.5 PR 2 — app-bids-pipeline.ts visibility + handler (source-read)', () => {
  const src = readFileSync(APP_BIDS_PIPELINE_PATH, 'utf-8');

  it('shows the Move to schedule button on won only', () => {
    const block = src.match(/else if \(status === 'won'\) \{[\s\S]*?popup-move-to-schedule[\s\S]*?\}/);
    expect(block, 'won → Move to schedule visibility block not found').not.toBeNull();
  });

  it('does NOT show the Move to schedule button on drafts', () => {
    // The popup has the action attributes; the visibility matrix only
    // flips the .hidden flag. The matrix line for drafts sends the
    // button (it's irrelevant on drafts; the form is hidden too).
    // The CRITICAL check is that the pipeline only unhides it on
    // 'won'. The drafts branch has no popup-move-to-schedule unhide.
    const draftsBranch = src.match(/if \(status === 'draft'\) \{[\s\S]*?else if \(status === 'sent'/);
    expect(draftsBranch, 'drafts branch not found').not.toBeNull();
    expect(draftsBranch![0]).not.toMatch(/popup-move-to-schedule/);
  });

  it('the dispatch table routes popup-move-to-schedule to a handler', () => {
    const block = src.match(/else if \(action === 'popup-move-to-schedule'\) \{[\s\S]*?handleMoveToSchedule/);
    expect(block, 'dispatch table entry for popup-move-to-schedule not found').not.toBeNull();
  });

  it('has the handleMoveToSchedule function', () => {
    expect(src).toMatch(/function handleMoveToSchedule\(bidId\)/);
    // Verify the function body refs the schedule endpoint + POST
    // method. The body has nested braces (the .then() callback), so
    // anchor on the comment block that follows the function (the
    // "v2 M2+ H5.3.1 — wire the IIFE-scoped helpers" block).
    const fnStart = src.search(/function handleMoveToSchedule\(bidId\)/);
    const fnEnd = src.slice(fnStart).search(/\n\s*\/\/ v2 M2\+ H5\.3\.1/);
    expect(fnEnd, 'handleMoveToSchedule closure not found').toBeGreaterThan(0);
    const body = src.slice(fnStart, fnStart + fnEnd);
    expect(body).toMatch(/fetch\('\/api\/bids\/' \+ encodeURIComponent\(bidId\) \+ '\/schedule'/);
    expect(body).toMatch(/method: 'POST'/);
  });

  it('the hydration seeds the datetime-local fields with today+9am + 2h', () => {
    const block = src.match(/M3\.5 PR 2 \(2026-08-19\) — hydrate the inline date\/time[\s\S]*?\}\s*\}/);
    expect(block, 'hydration block not found').not.toBeNull();
    expect(block![0]).toMatch(/start\.setHours\(9, 0, 0, 0\)/);
    expect(block![0]).toMatch(/end\.setHours\(11, 0, 0, 0\)/);
  });
});

describe('M3.5 PR 2 — app-bids.ts visibility + handler (source-read)', () => {
  const src = readFileSync(APP_BIDS_PATH, 'utf-8');

  it('shows the Move to schedule button on won only', () => {
    expect(src).toMatch(/setActionHidden\('popup-move-to-schedule', status !== 'won'\)/);
  });

  it('the dispatch table routes popup-move-to-schedule to a handler', () => {
    const block = src.match(/else if \(action === 'popup-move-to-schedule'\) \{[\s\S]*?handleMoveToSchedule/);
    expect(block, 'dispatch table entry for popup-move-to-schedule not found').not.toBeNull();
  });

  it('has the handleMoveToSchedule function', () => {
    expect(src).toMatch(/function handleMoveToSchedule\(bidId\)/);
    const fnStart = src.search(/function handleMoveToSchedule\(bidId\)/);
    // The list view's handler is followed by other handlers (handleSendToCustomer,
    // handleCreateInvoice, etc.). Anchor on the next "function handle" to delimit.
    const fnEnd = src.slice(fnStart).search(/\n\s*function handle/);
    expect(fnEnd, 'handleMoveToSchedule closure not found').toBeGreaterThan(0);
    const body = src.slice(fnStart, fnStart + fnEnd);
    expect(body).toMatch(/fetch\('\/api\/bids\/' \+ encodeURIComponent\(bidId\) \+ '\/schedule'/);
  });
});
