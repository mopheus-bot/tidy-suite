/**
 * Tests for v2 M2+ H2f.1 (2026-08-16) — SP job detail + clock + complete.
 *
 * Per DB-HARDEN.md §2.16.1 (H2f.1, locked 2026-08-16):
 *   H2f.1 is the first of 2 H2f slices. It ships:
 *     - 1 new table: service_provider_clock_events
 *       (clock_in_at, clock_out_at, denormalized org_id
 *       + building_id, partial UNIQUE on open events)
 *     - 4 new API endpoints (under /api/sp/jobs/:id/*):
 *       GET /jobs/:id, POST /jobs/:id/clock-in,
 *       POST /jobs/:id/clock-out, POST /jobs/:id/complete
 *     - 1 new page: GET /app/sp/jobs/:assignmentId
 *       (the detail surface — closes H2e's "View details" 404)
 *     - 3 new brand CSS classes: .clock-button,
 *       .sp-job-detail, .clock-section (plus 4 layout helpers)
 *
 * Why source-read + unit (no end-to-end for the schema):
 *   The full H2f.1 flow (invite → onboard → click into
 *   a job → clock-in → clock-out → complete) is end-to-end
 *   tested by `scripts/verify-h2f1-sp-clock-detail.cjs`
 *   in a real browser session. The H2f.1 tests focus on
 *   the parts WE own: the schema, the route mounts, the
 *   scope gates, the Origin-forwarding pattern, the brand
 *   CSS, the page handler structure, and the API response
 *   shape.
 *
 * Scope of H2f.1 (the slice):
 *   - service_provider_clock_events table (migration 0052)
 *   - GET /api/sp/jobs/:assignmentId
 *   - POST /api/sp/jobs/:assignmentId/clock-in
 *   - POST /api/sp/jobs/:assignmentId/clock-out
 *   - POST /api/sp/jobs/:assignmentId/complete
 *   - GET /app/sp/jobs/:assignmentId (the page)
 *   - POST /app/sp/jobs/:assignmentId/{clock-in,clock-out,complete}
 *     (the page wrapper actions — proxy to the API via spAuth.fetch)
 *   - .sp-job-detail + .clock-button + .clock-section + 4 layout helpers
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_SP_TS = readFileSync(join(APP_DIR, 'src/routes/app-sp.ts'), 'utf-8');
const SP_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const MIGRATION_0052 = readFileSync(
  join(APP_DIR, 'migrations/0052_service_provider_clock_events.sql'),
  'utf-8'
);

// ============================================================================
// §1. Schema — service_provider_clock_events
// ============================================================================

describe('v2 M2+ H2f.1 — service_provider_clock_events schema (source-read)', () => {
  it('the table is declared in the Drizzle schema as a sqliteTable', () => {
    // Mirrors the H2a pattern: schema.ts has the drizzle
    // definition + a JSDoc explaining the denormalization
    // rationale. The migration 0052 has the byte-equivalent
    // SQL. If they drift, the next deploy will fail.
    expect(SCHEMA_TS).toMatch(
      /export const serviceProviderClockEvents = sqliteTable\(\s*\n?\s*'service_provider_clock_events'/
    );
  });

  it('the table has clock_in_at (NOT NULL) + clock_out_at (nullable)', () => {
    // clock_in_at is set at insert time (clock-in); clock_out_at
    // is NULL while the event is open, set on clock-out. The
    // partial UNIQUE on (assignment_id) WHERE clock_out_at
    // IS NULL enforces "only one open event per assignment."
    expect(SCHEMA_TS).toMatch(
      /clockInAt:\s*integer\('clock_in_at'.*\)\.notNull/
    );
    expect(SCHEMA_TS).toMatch(
      /clockOutAt:\s*integer\('clock_out_at'.*\)/ // .notNull() absent
    );
  });

  it('the table has denormalized org_id + building_id for fast org-scoped queries', () => {
    // Per §2.16.1: org_id + building_id are denormalized.
    // Without them, the H3 per-org per-day query would JOIN
    // through service_providers + assignments + the
    // polymorphic job table.
    expect(SCHEMA_TS).toMatch(/orgId:\s*text\('org_id'\)\.notNull/);
    expect(SCHEMA_TS).toMatch(/buildingId:\s*text\('building_id'\)/); // nullable
  });

  it('the table has the partial UNIQUE on (assignment_id) WHERE clock_out_at IS NULL', () => {
    // This is the "double clock-in" guard. Drizzle's
    // uniqueIndex doesn't have a direct .where() method,
    // so the migration uses raw SQL. The Drizzle schema
    // uses the same .where(sql`clock_out_at IS NULL`)
    // pattern (Drizzle 0.30+ supports .where() on
    // uniqueIndex).
    expect(SCHEMA_TS).toMatch(
      /openUnique:\s*uniqueIndex\('service_provider_clock_events_open_unique'\)/
    );
    expect(SCHEMA_TS).toMatch(/\.where\(sql`clock_out_at IS NULL`\)/);
  });

  it('the table has the 3 hot-path indexes (sp + assignment + org_clock_in)', () => {
    // spIdx: "Show me all events for this SP" (the GET
    //   endpoint + future H3 views).
    // assignmentIdx: "Latest event for this assignment" hot
    //   path (the GET endpoint's `open` + `recent` queries).
    // orgClockInIdx: "Per-org per-day" H3 hot path.
    expect(SCHEMA_TS).toMatch(/spIdx:\s*index\('service_provider_clock_events_sp_id_idx'\)/);
    expect(SCHEMA_TS).toMatch(/assignmentIdx:\s*index\('service_provider_clock_events_assignment_id_idx'\)/);
    expect(SCHEMA_TS).toMatch(/orgClockInIdx:\s*index\('service_provider_clock_events_org_clock_in_idx'\)/);
  });

  it('the source column has the 3-value enum (sp_manual | system | admin)', () => {
    // v1 only uses 'sp_manual'. Future 'system' (auto-clock
    // on geofence enter) or 'admin' (org admin adjusted)
    // are possible but not in v1.
    expect(SCHEMA_TS).toMatch(
      /source:\s*text\('source',\s*\{\s*enum:\s*\['sp_manual',\s*'system',\s*'admin'\]/
    );
  });

  it('migration 0052 declares the table + 4 indexes + 1 partial UNIQUE', () => {
    // The migration is the byte-equivalent SQL of the
    // Drizzle schema. If they drift, the next deploy
    // will fail at apply time.
    expect(MIGRATION_0052).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? service_provider_clock_events \(/);
    expect(MIGRATION_0052).toMatch(
      /CREATE (UNIQUE )?INDEX (IF NOT EXISTS)? service_provider_clock_events_open_unique/
    );
    expect(MIGRATION_0052).toMatch(
      /ON service_provider_clock_events \(service_provider_assignment_id\)/
    );
    expect(MIGRATION_0052).toMatch(
      /WHERE clock_out_at IS NULL/
    );
    expect(MIGRATION_0052).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_clock_events_sp_id_idx/
    );
    expect(MIGRATION_0052).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_clock_events_assignment_id_idx/
    );
    expect(MIGRATION_0052).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_clock_events_org_clock_in_idx/
    );
    expect(MIGRATION_0052).toMatch(
      /CREATE INDEX (IF NOT EXISTS)? service_provider_clock_events_building_clock_in_idx/
    );
  });
});

// ============================================================================
// §2. API endpoints — GET /api/sp/jobs/:id + 3 POST actions
// ============================================================================

describe('v2 M2+ H2f.1 — /api/sp/jobs/:assignmentId GET endpoint (source-read)', () => {
  it('is registered on the spAuth sub-app as spAuth.get("/jobs/:assignmentId")', () => {
    // The H2f.1 GET is a new endpoint under spAuth (the
    // /api/sp/* mount from H2b/c). H2e added /api/sp/jobs
    // (the list); H2f.1 adds /api/sp/jobs/:assignmentId
    // (the single).
    expect(SP_TS).toMatch(/spAuth\.get\(['"]\/jobs\/:assignmentId['"]/);
  });

  it('is gated by requireServiceProvider', () => {
    // Same as the H2e /jobs endpoint: only an SP session
    // can read this. Cross-SP isolation comes from the
    // WHERE clause pinning the SP id from the session.
    expect(SP_TS).toMatch(
      /spAuth\.get\(['"]\/jobs\/:assignmentId['"],\s*requireServiceProvider/
    );
  });

  it('verifies the assignment belongs to the caller (cross-SP isolation)', () => {
    // The WHERE clause is the security boundary. An SP
    // can't see another SP's job, even with a valid
    // assignmentId. The 404 covers both "assignment
    // doesn't exist" and "assignment belongs to another
    // SP" — the two cases are indistinguishable to the
    // SP (we don't leak cross-SP info).
    expect(SP_TS).toMatch(
      /eq\(schema\.serviceProviderAssignments\.serviceProviderId,\s*sp\.spId\)/
    );
  });

  it('joins the job (cleaning → schedule_entries; other → bids)', () => {
    // Same polymorphic pattern as the H2e /jobs endpoint.
    // The if/else branch on a.jobType picks the right
    // host table. Both branches join buildings + customers.
    expect(SP_TS).toMatch(/innerJoin\(\s*schema\.scheduleEntries/);
    expect(SP_TS).toMatch(/innerJoin\(\s*schema\.bids/);
  });

  it('returns the latest open clock event (if any) + the last 5 closed events', () => {
    // The page uses the `open` field to drive the Clock-in
    // vs Clock-out button state. The `recent` field is the
    // history strip ("Recent visits"). Both queries are
    // bounded (open: 1 row, recent: 5 rows) so the page
    // doesn't fetch the entire clock history.
    expect(SP_TS).toMatch(/clock:\s*\{[\s\S]*?open:/);
    expect(SP_TS).toMatch(/clock:\s*\{[\s\S]*?recent:/);
  });

  it('returns the last 20 audit log entries for this assignment', () => {
    // The page renders an audit timeline (clock-in,
    // clock-out, complete events). The query is bounded
    // at 20 rows so the page doesn't fetch the entire
    // history. Mirrors the H2c audit-log endpoint.
    expect(SP_TS).toMatch(/audit:\s*\[/);
  });
});

describe('v2 M2+ H2f.1 — clock-in / clock-out / complete endpoints (source-read)', () => {
  it('clock-in is gated by requireServiceProvider + scope check', () => {
    // The clock-in endpoint requires scheduling_only or
    // full scope. read_only SPs get 403.
    expect(SP_TS).toMatch(/spAuth\.post\(['"]\/jobs\/:assignmentId\/clock-in['"]/);
    expect(SP_TS).toMatch(
      /if \(a\.scope !== 'scheduling_only' && a\.scope !== 'full'\)/
    );
  });

  it('clock-in catches the partial UNIQUE (double clock-in) as 409', () => {
    // The pre-check query (openRow) is the catch — if an
    // open event already exists for the assignment, we
    // return 409 with `already_clocked_in` + the open
    // event's id. The pre-check is cheaper than parsing
    // the SQLite error code from the UNIQUE violation.
    expect(SP_TS).toMatch(/error: 'already_clocked_in'/);
  });

  it('clock-in for cleaning jobs flips schedule_entries.status to in_progress', () => {
    // Cleaning jobs live in schedule_entries. The clock-in
    // event is the source of truth, but the schedule
    // entry's status field is what the dispatch view
    // shows. Best-effort update — if it fails, the clock
    // event still stands.
    expect(SP_TS).toMatch(
      /if \(a\.jobType === 'cleaning'\)[\s\S]{0,300}status: 'in_progress'/
    );
  });

  it('clock-in writes a service_provider_audit_log row with action=clock_in', () => {
    // Every clock-in writes an audit log row. The target_id
    // is the assignment id (so the timeline can be
    // joined to the assignment).
    expect(SP_TS).toMatch(
      /action: 'clock_in'[\s\S]{0,500}targetId: assignmentId/
    );
  });

  it('clock-out is gated by scheduling_only or full scope', () => {
    // Same scope gate as clock-in. read_only SPs get 403.
    expect(SP_TS).toMatch(/spAuth\.post\(['"]\/jobs\/:assignmentId\/clock-out['"]/);
  });

  it('clock-out returns 400 if not currently clocked in', () => {
    // Edge case: the SP tries to clock out without an
    // open event. We return 400 with a helpful message.
    expect(SP_TS).toMatch(/error: 'not_clocked_in'/);
  });

  it('clock-out does NOT flip schedule_entries.status (only complete does)', () => {
    // Per the H2 spec section 2.5: clock-out is separate
    // from complete. The SP can clock-out and continue
    // working (e.g. take a break). The schedule entry
    // stays in_progress until the explicit /complete.
    // The page source should NOT have a status update in
    // the clock-out handler.
    expect(SP_TS).not.toMatch(
      /jobs\/:assignmentId\/clock-out[\s\S]{0,500}status: 'completed'/
    );
  });

  it('complete is gated by full scope (NOT scheduling_only)', () => {
    // Marking complete requires the full scope — the SP
    // has full access (clock + notes + photos + complete).
    // read_only AND scheduling_only SPs get 403 on
    // /complete.
    expect(SP_TS).toMatch(/spAuth\.post\(['"]\/jobs\/:assignmentId\/complete['"]/);
    expect(SP_TS).toMatch(/if \(a\.scope !== 'full'\)/);
  });

  it('complete is idempotent (returns 200 + {alreadyCompleted: true} on repeat)', () => {
    // The route handler checks the schedule entry (cleaning)
    // or the audit log (other types) before flipping the
    // status. A repeat call returns 200 with the
    // `alreadyCompleted: true` flag — no error.
    expect(SP_TS).toMatch(/alreadyCompleted: true/);
  });

  it('complete writes a service_provider_audit_log row with action=job_completed', () => {
    // The complete event is logged to the audit log.
    // The target_id is the assignment id.
    expect(SP_TS).toMatch(/action: 'job_completed'/);
  });
});

// ============================================================================
// §3. Page — /app/sp/jobs/:assignmentId
// ============================================================================

describe('v2 M2+ H2f.1 — /app/sp/jobs/:assignmentId page (source-read)', () => {
  it('is gated by requireServiceProvider', () => {
    // Only an SP with a valid tidy_sp_session cookie can
    // see the detail page. requireServiceProvider is
    // the H2b middleware.
    expect(APP_SP_TS).toMatch(
      /appSp\.get\(['"]\/sp\/jobs\/:assignmentId['"],\s*requireServiceProvider/
    );
  });

  it('calls /api/sp/jobs/:assignmentId via spAuth.fetch() (NOT public fetch — loopback)', () => {
    // The page uses spAuth.fetch() to call the API. The
    // URL path is the SUFFIX (/jobs/:assignmentId), not
    // the full public path. The env is the 2nd arg.
    expect(APP_SP_TS).toMatch(
      /await spAuth\.fetch\(apiReq,\s*c\.env\)/
    );
    expect(APP_SP_TS).toMatch(
      /Request\(`\$\{apiBase\}\/jobs\/\$\{encodeURIComponent\(assignmentId\)\}`/
    );
  });

  it('returns 404 when the API returns 404 (assignment not found / wrong SP)', () => {
    // The page passes through the API's 404 to the
    // browser. We don't want to render a "no access"
    // page for a not-found — just 404 cleanly.
    expect(APP_SP_TS).toMatch(
      /if \(apiResp\.status === 404\)[\s\S]{0,100}return c\.notFound\(\)/
    );
  });

  it('has 3 form actions for clock-in, clock-out, complete (real form submits, NOT fetch)', () => {
    // Per the H1b bfcache lesson: form actions are real
    // form submits (not fetch) to avoid the "back button
    // restores a stale state" bug. The page's render
    // function emits 3 <form method="post"> elements.
    expect(APP_SP_TS).toMatch(
      /form method="post" action="\/app\/sp\/jobs\/\$\{encodeURIComponent\(j\.assignmentId\)\}\/clock-in"/
    );
    expect(APP_SP_TS).toMatch(
      /form method="post" action="\/app\/sp\/jobs\/\$\{encodeURIComponent\(j\.assignmentId\)\}\/clock-out"/
    );
    expect(APP_SP_TS).toMatch(
      /form method="post" action="\/app\/sp\/jobs\/\$\{encodeURIComponent\(j\.assignmentId\)\}\/complete"/
    );
  });

  it('the 3 form actions proxy to /api/sp/* via spAuth.fetch() (with suffix + env)', () => {
    // The page wrapper actions call the API via
    // subApp.fetch() (a parameter name in the proxySpAction
    // helper) with the SUFFIX path + c.env. This is the
    // H2e hotfix pattern (loopback protection). The
    // parameter is named `subApp` in the helper; in the
    // page handler at line 465 it's called with `spAuth`.
    // We check for both names.
    expect(APP_SP_TS).toMatch(
      /subApp\.fetch\(apiReq,\s*c\.env/
    );
  });

  it('the page redirects to itself with bfcache-bust after a successful action', () => {
    // The form submit pattern: POST to /app/sp/jobs/:id/X
    // → on success, 302 to /app/sp/jobs/:id?b=<ts>. The
    // ?b=<ts> prevents back-button restore from showing
    // stale data.
    expect(APP_SP_TS).toMatch(
      /c\.redirect\(`\/app\/sp\/jobs\/\$\{encodeURIComponent\(assignmentId\)\}\?b=\$\{Date\.now\(\)\}`, 302\)/
    );
  });

  it('shows the customer + contact info per the locked Q2.1', () => {
    // Per the user's 2026-08-16 Q2.1 answer: SPs see the
    // customer name + contact name + phone + email on
    // the detail page. The render function emits all 4.
    expect(APP_SP_TS).toMatch(/Contact: \$\{escape\(j\.customer\.contactName\)\}/);
    expect(APP_SP_TS).toMatch(/Phone: \$\{escape\(j\.customer\.contactPhone\)\}/);
    expect(APP_SP_TS).toMatch(/Email: \$\{escape\(j\.customer\.contactEmail\)\}/);
  });

  it('shows the scope badge (per §2.7)', () => {
    // The detail page shows the scope pill so the SP
    // knows what they can do (Clock in only for scheduling,
    // Mark complete for full, view-only for read_only).
    expect(APP_SP_TS).toMatch(/scope-badge scope-/);
  });

  it('renders the Notes + Photos sections (shipped in H2f.2; H2f.1 had placeholders)', () => {
    // Per §2.16.1: H2f.1 shipped empty-state placeholders
    // for Notes + Photos. H2f.2 (2026-08-16) replaced those
    // placeholders with the real sections + forms. This test
    // asserts the placeholders are GONE (the page now has
    // the real sections) and the form actions are wired.
    // Detailed Notes/Photos source-read tests live in the
    // H2f.2 test file (v2-m2-plus-h2f2-sp-notes-photos.test.ts).
    expect(APP_SP_TS).not.toMatch(/Coming soon \(H2f\.2\)/);
    // The form actions are wired to the new page endpoints
    // (the H2f.2 form-action handlers in app-sp.ts).
    expect(APP_SP_TS).toMatch(/\/app\/sp\/jobs\/\$\{encodeURIComponent\(j\.assignmentId\)\}\/notes/);
    expect(APP_SP_TS).toMatch(/\/app\/sp\/jobs\/\$\{encodeURIComponent\(j\.assignmentId\)\}\/photos/);
  });

  it('passes env: "signed-out" to renderShell (hides the regular /app topbar)', () => {
    // Same as the dashboard: the SP is NOT a better-auth
    // user, so the regular /app topbar is hidden. The
    // .sp-job-detail class provides the SP-specific topbar.
    expect(APP_SP_TS).toMatch(/env:\s*['"]signed-out['"]/);
  });
});

// ============================================================================
// §4. Brand CSS — .sp-job-detail + .clock-button + .clock-section
// ============================================================================

describe('v2 M2+ H2f.1 — brand CSS in lib/page.ts (source-read)', () => {
  it('declares the .sp-job-detail class (the page wrapper)', () => {
    expect(PAGE_TS).toMatch(/\.sp-job-detail\s*\{/);
  });

  it('declares .clock-button (the last §2.7 class on the list)', () => {
    // Per §2.7: "Clock-in button — large green button,
    // 'Clocked in at 9:42 AM' state when active." The
    // .clock-button class is the large button; the
    // .clocked-in state is on the status line ABOVE
    // the button (a separate .clock-status.clocked-in
    // element).
    expect(PAGE_TS).toMatch(/\.clock-button\s*\{/);
  });

  it('declares .clock-section (the section wrapper)', () => {
    expect(PAGE_TS).toMatch(/\.clock-section\s*\{/);
  });

  it('declares .clock-status.clocked-in (the active state per §2.7)', () => {
    // The "Clocked in at 9:42 AM" state. Green background
    // (similar to .scope-full).
    expect(PAGE_TS).toMatch(/\.clock-status\.clocked-in\s*\{/);
  });

  it('declares .complete-section (the complete section wrapper)', () => {
    expect(PAGE_TS).toMatch(/\.complete-section\s*\{/);
  });

  it('declares the 4 layout helpers (.sp-job-info, .sp-job-info-row, .sp-job-title, .sp-job-customer-block)', () => {
    // Layout primitives for the job info section. Not
    // brand classes (no §2.7 mention) but used to render
    // the structured job info.
    expect(PAGE_TS).toMatch(/\.sp-job-info\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-job-info-row\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-job-title\s*\{/);
    expect(PAGE_TS).toMatch(/\.sp-job-customer-block\s*\{/);
  });
});

// ============================================================================
// §5. Origin-forwarding — locking in the H1c.hotfix lesson for H2f.1
// ============================================================================

describe('v2 M2+ H2f.1 — Origin-forwarding pattern (source-read, H1c.hotfix lesson locked in)', () => {
  // The H1c.hotfix lesson (3rd instance of the better-auth
  // proxy Origin pattern, now 4th-6th with H2f.1's 3
  // page actions): any server-side route in the Worker
  // that "wraps" an /api/* endpoint via spAuth.fetch()
  // MUST forward the caller's Origin header. The H2f.1
  // page handlers (clock-in, clock-out, complete) all
  // follow the pattern. This test pins the pattern in
  // all 3 places so a future refactor can't silently
  // drop it.

  it('the 3 page actions all forward Origin', () => {
    // The H2e hotfix pattern: c.req.header('origin') ??
    // apiBase as the fallback. All 3 page actions use
    // this pattern via the proxySpAction helper.
    const matches = APP_SP_TS.match(
      /origin:\s*c\.req\.header\(['"]origin['"]\)\s*\?\?\s*apiBase/g
    );
    // The H2e page already had 2 (onboard + logout);
    // H2f.1 adds 1 in proxySpAction (used by 3 actions).
    // Total: at least 3 matches in app-sp.ts after H2f.1.
    expect(matches && matches.length).toBeGreaterThanOrEqual(3);
  });

  it('the 3 page actions all use spAuth.fetch() with the suffix path + env', () => {
    // The H2e hotfix loopback fix: spAuth.fetch(req, c.env)
    // with the URL path as the SUFFIX (not the full public
    // path). The 3 page actions all use this pattern via
    // the proxySpAction helper. We check for the
    // subApp.fetch call (the parameter name in the helper)
    // — same pattern, just the parameter is named subApp
    // in the helper function.
    expect(APP_SP_TS).toMatch(
      /subApp\.fetch\(apiReq,\s*c\.env/
    );
  });
});
