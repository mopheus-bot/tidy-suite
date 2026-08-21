/**
 * v2 M3.5 (2026-08-20) — Crews-as-columns SHIPPED + the optimize button
 * crew-id bug fixed.
 *
 * Per the M3.5 PR #1 (crew cap) deferred follow-up: the dispatch day
 * view rendered one column per crew MEMBER (the column's
 * `data-entity-crewUserId` was the member's user id). The 2026-08-20
 * fix swaps the column layout to one column per CREW (the column's
 * `data-entity-crewId` is the actual crew row id). The member chips
 * are rendered in the column header.
 *
 * The fix also caught a latent bug: the existing Optimize button
 * callers (the per-crew "Preview" button in the column header + the
 * "Optimize all" day-header button) were reading the column's
 * `data-entity-crewUserId` (the member id) and sending it to the
 * `/api/schedule/optimize` endpoint as `crewId`. The endpoint
 * expected the actual crew row id (the FK target). The 2026-08-20
 * fix sends the correct id.
 *
 * Lock-in tests (12 tests, 3 sections):
 *   §1. crewForDayRows query (the LEFT JOIN shape)
 *   §2. renderDayView opts signature (the new prop)
 *   §3. Column rendering (the unassigned + crew column kinds)
 *   §4. The optimize button bug fix (the crew.id usage)
 *   §5. The dnd handler update (the crewId body field)
 *
 * Cross-cutting rules enforced:
 *   - The unassigned column is at the FRONT of the grid (Option A).
 *   - The dnd drops on a crew column set e.crewId (= the column's
 *     crew id) and preserve e.crewUserId (= the lead user id).
 *   - The dnd drops on the unassigned column clear both crewId +
 *     crewUserId.
 *   - The Optimize button's data-optimize-crew attribute is the
 *     crew row id (NOT the member id — that was the bug).
 *   - The Optimize-all button reads data-entity-crewId (preferring
 *     over data-entity-crewUserId for backwards compat with the
 *     legacy per-member shape).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_SCHEDULE_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-schedule.ts'),
  'utf-8'
);

// ============================================================================
// §1. crewForDayRows query (the LEFT JOIN shape)
// ============================================================================

describe('M3.5 §1.22 (2026-08-20) — crewsForDay data shape', () => {
  it('the GET handler builds crewsForDay via crews LEFT JOIN crew_members LEFT JOIN user', () => {
    // The query joins the crews table to crewMembers (LEFT JOIN so
    // crews with 0 members still render) + user (LEFT JOIN so missing
    // members don't blow up the query).
    expect(APP_SCHEDULE_TS).toMatch(/from\(schema\.crews\)/);
    expect(APP_SCHEDULE_TS).toMatch(/leftJoin\(\s*schema\.crewMembers,/);
    expect(APP_SCHEDULE_TS).toMatch(/leftJoin\(\s*schema\.user,/);
  });

  it('members are sorted by role (lead first) then by name (stable display order)', () => {
    // The column header shows lead members first (the star ★ marker),
    // then members alphabetically by name.
    expect(APP_SCHEDULE_TS).toMatch(/ROLE_RANK/);
    expect(APP_SCHEDULE_TS).toMatch(/localeCompare\(b\.name\)/);
  });

  it('the lead user id is picked from the first "lead" member, falling back to the first member', () => {
    // The dispatch dnd reads crewUserId from the column's
    // data-entity-crewUserId attr (the lead user id). When the crew
    // has no 'lead' member, the first member is the fallback.
    expect(APP_SCHEDULE_TS).toMatch(/members.find\(\(m\) => m\.role === ['"]lead['"]\)/);
    expect(APP_SCHEDULE_TS).toMatch(/members\[0\]\?\.id/);
  });
});

// ============================================================================
// §2. renderDayView opts signature (the new prop)
// ============================================================================

describe('M3.5 §1.22 (2026-08-20) — renderDayView accepts crewsForDay', () => {
  it('renderDayView opts annotate crewsForDay (the new shape)', () => {
    // The renderDayView function declares crewsForDay as an
    // optional opt (the optional lets the legacy tests that don't
    // wire it still pass via the per-member fallback).
    expect(APP_SCHEDULE_TS).toMatch(/function renderDayView[\s\S]*?crewsForDay\?:/);
  });

  it('renderDayView destructures crewsForDay from opts', () => {
    expect(APP_SCHEDULE_TS).toMatch(/const \{[\s\S]*?crewsForDay,[\s\S]*?\} = opts;/);
  });

  it('renderSchedulePage forwards crewsForDay to renderDayView only (not renderWeekView)', () => {
    // The week view ignores crewsForDay (it renders the
    // customer-grouped grid, not the per-crew columns).
    expect(APP_SCHEDULE_TS).toMatch(
      /renderDayView\(\{[\s\S]*?crewsForDay,[\s\S]*?\}\)/
    );
  });

  it('the GET handler builds crewsForDay + passes it to renderSchedulePage', () => {
    // The GET handler runs the crewsForDay query after the crewRows
    // query + passes the result to renderSchedulePage.
    expect(APP_SCHEDULE_TS).toMatch(/crewsForDayMap/);
    expect(APP_SCHEDULE_TS).toMatch(/renderSchedulePage\(\{[\s\S]*?crewsForDay,/);
  });
});

// ============================================================================
// §3. Column rendering (the new shape)
// ============================================================================

describe('M3.5 §1.22 (2026-08-20) — unassigned column + crew columns', () => {
  it('the unassigned column renders at the front of the grid (Option A direction)', () => {
    // The unassigned column is the FIRST column in the column list
    // (pushed BEFORE the per-crew columns).
    expect(APP_SCHEDULE_TS).toMatch(/columnEntries\.push\(\{[\s\S]*?kind: ['"]unassigned['"]/);
  });

  it('each column carries data-entity-crewId (the actual crew row id)', () => {
    // The new crew columns carry data-entity-crewId (the FK target).
    // The legacy per-member columns carry data-entity-crewId="" (the
    // empty marker that the dnd handler reads as "no crewId").
    expect(APP_SCHEDULE_TS).toMatch(/data-entity-crewId="\$\{escapeAttr\(col\.id\)\}/);
  });

  it('each crew column header renders the member chip row (lead ★ marker)', () => {
    // The header template includes the member chips + the lead
    // star marker. The .dispatch-col-member-chip class is the
    // visual surface.
    expect(APP_SCHEDULE_TS).toMatch(/dispatch-col-member-chip/);
    expect(APP_SCHEDULE_TS).toMatch(/is-lead/);
    expect(APP_SCHEDULE_TS).toMatch(/★/);
  });

  it('the column header template includes the size badge (members.length + "(override)" when over cap)', () => {
    // The size badge shows the member count. When the crew has
    // sizeOverride=1, the badge shows "<N> (override)" with the
    // override background color.
    expect(APP_SCHEDULE_TS).toMatch(/dispatch-col-size-badge/);
    expect(APP_SCHEDULE_TS).toMatch(/override/);
  });

  it('the unassigned column carries empty crewId + crewUserId attrs (the drop-to-unassign path)', () => {
    // The unassigned column's data-entity-crewId + data-entity-crewUserId
    // are empty strings (the dnd handler reads both as null + sets
    // both to empty on drop).
    expect(APP_SCHEDULE_TS).toMatch(/data-entity-id=\"unassigned\" data-entity-crewId=\"\" data-entity-crewUserId=\"\"/);
  });
});

// ============================================================================
// §4. The optimize button bug fix
// ============================================================================

describe('M3.5 §1.22 (2026-08-20) — Optimize button uses crew row id (not member id)', () => {
  it('the per-crew Optimize button uses crew.id (the FK target)', () => {
    // The bug was passing m.id (the member's user id) instead of
    // crew.id (the actual crew row id). The fix is in the
    // renderCrewColumnHeader template.
    expect(APP_SCHEDULE_TS).toMatch(/data-optimize-crew="\$\{escapeAttr\(crew\.id\)\}/);
  });

  it('the Optimize-all button reads data-entity-crewId (preferring over data-entity-crewUserId)', () => {
    // The optimize-all handler reads both attrs (the new shape
    // populates data-entity-crewId; the legacy per-member layout
    // populates data-entity-crewUserId). The new code prefers the
    // crewId when both are present.
    expect(APP_SCHEDULE_TS).toMatch(/var crewId = col\.getAttribute\(['"]data-entity-crewId['"]\)/);
    expect(APP_SCHEDULE_TS).toMatch(/var crewUserId = col\.getAttribute\(['"]data-entity-crewUserId['"]\)/);
    expect(APP_SCHEDULE_TS).toMatch(/var apiId = crewId \|\| crewUserId/);
  });

  it('the Optimize-all handler skips the unassigned column (the unassigned has no crewId)', () => {
    // The unassigned column carries empty values for both attrs;
    // the handler skips it explicitly so the modal doesn't show
    // an "Optimize" row for the unassigned bucket.
    expect(APP_SCHEDULE_TS).toMatch(/if \(col\.classList\.contains\(['"]dispatch-col-unassigned['"]\)\) return/);
  });
});

// ============================================================================
// §5. The dnd handler update (the crewId body field)
// ============================================================================

describe('M3.5 §1.22 (2026-08-20) — dnd handler sends crewId in the PATCH body', () => {
  it('the handleDrop resolves crewId from the column data-entity-crewId attribute', () => {
    // The drop handler reads the column's data-entity-crewId + uses
    // it as the entry's new crewId. The legacy per-member layout
    // keeps crewId=null (the dnd preserves the old behavior).
    expect(APP_SCHEDULE_TS).toMatch(/data-entity-crewId/);
    expect(APP_SCHEDULE_TS).toMatch(/body\.crewId = drop\.crewId \|\| null/);
  });

  it('the handleDrop detects the unassigned column drop by dispatch-col-unassigned class', () => {
    // The handleDrop checks the target's class to set body.crewId
    // = null on the unassigned drop.
    expect(APP_SCHEDULE_TS).toMatch(/target\.classList\.contains\(['"]dispatch-col-unassigned['"]\)/);
  });

  it('the handleDrop detects the crew column drop by dispatch-col-crew class', () => {
    // The handleDrop checks the target's class to set body.crewId
    // = drop.crewId on the crew column drop.
    expect(APP_SCHEDULE_TS).toMatch(/target\.classList\.contains\(['"]dispatch-col-crew['"]\)/);
  });

  it('the resolveDrop function reads both data-entity-crewId + data-entity-crewUserId', () => {
    // The resolveDrop returns the crewId + crewUserId pair from the
    // target column's data attrs. The legacy per-member columns
    // have crewId="" + crewUserId=member.id; the new crew columns
    // have crewId=crew.id + crewUserId=lead.id.
    expect(APP_SCHEDULE_TS).toMatch(/var crewId = target\.getAttribute\(['"]data-entity-crewId['"]\)/);
  });
});
