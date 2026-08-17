/**
 * Tests for v2 M2+ H3a (2026-08-16) — Activity feed + page.
 *
 * Per DB-HARDEN.md §3 (H3 plan, locked 2026-08-16):
 *   H3a is the data + API + page slice. It ships:
 *     - 1 new migration: usage_events_user_id_idx (the per-user
 *       query hot path)
 *     - 1 new helper: lib/activity.ts (getActivityForOrg +
 *       getTopUsersForOrg + resolveTargetLabels + cursor
 *       pagination)
 *     - 1 new API: GET /api/team/activity (paginated feed) +
 *       GET /api/team/activity/top-users (per-user breakdown)
 *     - 1 new page: /app/team/activity (filter bar + table +
 *       per-user breakdown card)
 *     - Team sub-nav: "Activity" added to /app/team/{roster,
 *       crews, service-providers, activity} sub-pages
 *     - H3b (next slice) will ship: CSV export + the 3 Q-locks
 *       (admins-only gate, 24-month retention, SP audit log
 *       in scope)
 *
 * Why source-read + not integration tests:
 *   The full activity feed is end-to-end tested by the
 *   `verify-h3a-activity-page.cjs` live-verify (next step).
 *   The in-session tests focus on:
 *     - The schema (the new index is declared)
 *     - The migration (the index is created)
 *     - The helper (exports, function signatures, the cursor
 *       format)
 *     - The API (mount, gating, response shape)
 *     - The page (renders, has the filter form, the table,
 *       the per-user breakdown card, the team sub-nav)
 *   The actual data flow (writes to usageEvents + auditLog
 *   + service_provider_audit_log + reads via the page) is
 *   covered by the live-verify against prod.
 *
 * Cross-project lessons applied:
 *   - The H2f.2 + H2 stream established "small slice + stable
 *     API = high live-verify pass rate". H3a is bigger than
 *     H2f.1+f.2 combined (~2K lines for the slice), but the
 *     data layer is already in place (3 existing tables
 *     + 6 existing writers), so the new code is all
 *     read-path.
 *   - The H8 lesson: when adding a new response shape to
 *     a shared middleware, the existing tests that hit
 *     the same middleware in a different context are the
 *     cheapest place to find the rule boundary. H3a doesn't
 *     touch the 3 auth middlewares (no new gating), so the
 *     H8 fix doesn't apply.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const MIGRATION_0054 = readFileSync(
  join(APP_DIR, 'migrations/0054_usage_events_user_id_idx.sql'),
  'utf-8'
);
const ACTIVITY_TS = readFileSync(join(APP_DIR, 'src/lib/activity.ts'), 'utf-8');
const API_TEAM_ACTIVITY = readFileSync(
  join(APP_DIR, 'src/routes/api-team-activity.ts'),
  'utf-8'
);
const APP_TEAM_ACTIVITY = readFileSync(
  join(APP_DIR, 'src/routes/app-team-activity.ts'),
  'utf-8'
);
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const APP_TEAM_ROSTER = readFileSync(
  join(APP_DIR, 'src/routes/app-team-roster.ts'),
  'utf-8'
);
const APP_TEAM_CREWS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-crews.ts'),
  'utf-8'
);
const APP_TEAM_SERVICE_PROVIDERS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-service-providers.ts'),
  'utf-8'
);

// ============================================================================
// §1. Schema + migration
// ============================================================================

describe('v2 M2+ H3a — schema + migration (source-read)', () => {
  it('declares the usage_events_user_id_idx on (user_id, created_at)', () => {
    // The new index covers the per-user query hot path
    // (the "user X's activity in the date range" query +
    // the per-user breakdown card). user_id is the leading
    // column (more selective than org_id in the per-user
    // path); created_at is second (matches the ORDER BY
    // for the page).
    expect(SCHEMA_TS).toMatch(/userIdCreatedIdx/);
    expect(SCHEMA_TS).toMatch(/['"]usage_events_user_id_idx['"]/);
    expect(SCHEMA_TS).toMatch(/index\(['"]usage_events_user_id_idx['"]\)\.on\(t\.userId, t\.createdAt\)/);
  });

  it('the migration creates the matching index on prod D1', () => {
    expect(MIGRATION_0054).toMatch(/CREATE INDEX usage_events_user_id_idx/);
    expect(MIGRATION_0054).toMatch(/ON usage_events \(user_id, created_at\)/);
  });
});

// ============================================================================
// §2. lib/activity.ts — the helper
// ============================================================================

describe('v2 M2+ H3a — lib/activity.ts (source-read)', () => {
  it('exports getActivityForOrg (the merged feed)', () => {
    expect(ACTIVITY_TS).toMatch(/export async function getActivityForOrg/);
  });

  it('exports getTopUsersForOrg (the per-user breakdown card)', () => {
    expect(ACTIVITY_TS).toMatch(/export async function getTopUsersForOrg/);
  });

  it('reads from 3 source tables (usageEvents, auditLog, service_provider_audit_log)', () => {
    // The helper merges 3 sources per the §3.1 plan. The
    // 'scope' filter controls which sources to read.
    expect(ACTIVITY_TS).toMatch(/schema\.usageEvents/);
    expect(ACTIVITY_TS).toMatch(/schema\.auditLog/);
    expect(ACTIVITY_TS).toMatch(/schema\.serviceProviderAuditLog/);
  });

  it('honors the 4 scope values (all | user_actions | system_events | sp_actions)', () => {
    // The 4 scope values are referenced as string literals
    // throughout the helper (the if branches + the type
    // union). The exact match is the type union declaration.
    expect(ACTIVITY_TS).toMatch(
      /['"]all['"] \| ['"]user_actions['"] \| ['"]system_events['"] \| ['"]sp_actions['"]/
    );
  });

  it('uses cursor pagination with (timestamp DESC, id ASC) ordering', () => {
    // The cursor format: base64-encoded {t, i} tuple. The
    // ordering: newest first; the `id` tiebreaker makes the
    // total order stable when two events share a millisecond
    // (the H2f.2 SP clock events did the same thing).
    expect(ACTIVITY_TS).toMatch(/encodeCursor/);
    expect(ACTIVITY_TS).toMatch(/decodeCursor/);
    expect(ACTIVITY_TS).toMatch(/desc\(schema\.usageEvents\.createdAt\), schema\.usageEvents\.id/);
  });

  it('over-fetches by 1 row for correct cursor calculation', () => {
    // The pattern: fetch limit+1, slice to limit, the
    // extra row is the "is there a next page?" signal.
    expect(ACTIVITY_TS).toMatch(/fetchLimit = limit \+ 1/);
  });

  it('resolves user names in a single batched SELECT per source', () => {
    // The helper does 1 SELECT for all member ids + 1
    // SELECT for all SP ids in the page. Caches in a Map
    // so N rows referencing the same user do 1 SELECT.
    expect(ACTIVITY_TS).toMatch(/resolveUserNames/);
    expect(ACTIVITY_TS).toMatch(/inArray\(schema\.user\.id/);
    expect(ACTIVITY_TS).toMatch(/inArray\(schema\.serviceProviders\.id/);
  });

  it('resolves target labels in batched SELECTs per target type', () => {
    // Per-type SELECT (1 per type per page) + cached in a
    // Map. For a page with 30 customers + 20 bids, this
    // is 2 SELECTs instead of 50.
    expect(ACTIVITY_TS).toMatch(/resolveTargetLabels/);
    expect(ACTIVITY_TS).toMatch(/byType\.get\(['"]customer['"]\)/);
    expect(ACTIVITY_TS).toMatch(/byType\.get\(['"]bid['"]\)/);
    expect(ACTIVITY_TS).toMatch(/byType\.get\(['"]prospect['"]\)/);
    expect(ACTIVITY_TS).toMatch(/byType\.get\(['"]building['"]\)/);
    expect(ACTIVITY_TS).toMatch(/byType\.get\(['"]profile['"]\)/);
  });

  it('handles deleted targets gracefully (the label shows "(deleted X)")', () => {
    // If a customer is deleted after an event references it,
    // the label still renders. The "(deleted X)" placeholder
    // is the standard pattern (per the H7 customer-deleted
    // page that does the same).
    expect(ACTIVITY_TS).toMatch(/\(deleted customer\)/);
    expect(ACTIVITY_TS).toMatch(/\(deleted bid\)/);
    expect(ACTIVITY_TS).toMatch(/\(deleted prospect\)/);
    expect(ACTIVITY_TS).toMatch(/\(deleted building\)/);
    expect(ACTIVITY_TS).toMatch(/\(deleted profile\)/);
  });
});

// ============================================================================
// §3. /api/team/activity — the API
// ============================================================================

describe('v2 M2+ H3a — /api/team/activity API (source-read)', () => {
  it('mounts the router with requireAuth gating', () => {
    expect(API_TEAM_ACTIVITY).toMatch(/activityApi\.use\(['"]\*['"], requireAuth\)/);
  });

  it('GET / returns events + nextCursor + total in the response', () => {
    // The §3.4 response shape.
    expect(API_TEAM_ACTIVITY).toMatch(
      /return c\.json\(\{\s*events: result\.rows,\s*nextCursor: result\.nextCursor,\s*total: result\.total/
    );
  });

  it('parses comma-separated userId + type query params (multi-select)', () => {
    // The filter is comma-separated to support multi-select
    // without an array URL param (which is hard to roundtrip).
    expect(API_TEAM_ACTIVITY).toMatch(/\.split\(['"],['"]\)/);
  });

  it('defaults the date range to the last 7 days when from/to are missing', () => {
    expect(API_TEAM_ACTIVITY).toMatch(/SEVEN_DAYS_MS = 7 \* 24 \* 60 \* 60 \* 1000/);
    expect(API_TEAM_ACTIVITY).toMatch(/now - SEVEN_DAYS_MS/);
  });

  it('validates the scope param (4 valid values, 400 on invalid)', () => {
    expect(API_TEAM_ACTIVITY).toMatch(
      /validScopes = \[['"]all['"], ['"]user_actions['"], ['"]system_events['"], ['"]sp_actions['"]\] as const/
    );
    expect(API_TEAM_ACTIVITY).toMatch(/invalid_scope/);
  });

  it('validates the date range (from < to, ISO date strings, 400 on invalid)', () => {
    expect(API_TEAM_ACTIVITY).toMatch(/invalid_date/);
    expect(API_TEAM_ACTIVITY).toMatch(/invalid_range/);
  });

  it('validates the limit (integer 1-200, 400 on invalid)', () => {
    expect(API_TEAM_ACTIVITY).toMatch(/invalid_limit/);
    expect(API_TEAM_ACTIVITY).toMatch(/limitParam < 1 \|\| limitParam > 200 \|\| !Number\.isInteger\(limitParam\)/);
    // The helper clamps the limit too (defense in depth):
    expect(ACTIVITY_TS).toMatch(/Math\.min\(Math\.max\(pagination\.limit, 1\), 200\)/);
  });

  it('also mounts the top-users endpoint', () => {
    // The per-user breakdown card calls this.
    expect(API_TEAM_ACTIVITY).toMatch(
      /activityApi\.get\(['"]\/top-users['"],/
    );
  });
});

// ============================================================================
// §4. /app/team/activity — the page
// ============================================================================

describe('v2 M2+ H3a — /app/team/activity page (source-read)', () => {
  it('mounts the router with requireAuth gating', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/appTeamActivity\.use\(['"]\*['"], requireAuth\)/);
  });

  it('parses the same query params as the API (userId, type, scope, from, to, cursor)', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]userId['"]\)/);
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]type['"]\)/);
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]scope['"]\)/);
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]from['"]\)/);
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]to['"]\)/);
    expect(APP_TEAM_ACTIVITY).toMatch(/c\.req\.query\(['"]cursor['"]\)/);
  });

  it('fetches the feed + the top-users breakdown in parallel', () => {
    // 2 SELECT calls share the runtime (Promise.all), not
    // serialized. The page returns when both are done.
    expect(APP_TEAM_ACTIVITY).toMatch(/Promise\.all/);
    expect(APP_TEAM_ACTIVITY).toMatch(/getActivityForOrg/);
    expect(APP_TEAM_ACTIVITY).toMatch(/getTopUsersForOrg/);
  });

  it('returns no-store (the page is dynamic + auth-gated)', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/Cache-Control.*no-store/);
  });

  it('renders the filter bar with userId, type, scope, from, to fields', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/<form method="get" class="filter-bar"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/name="userId"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/name="type"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/name="scope"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/name="from"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/name="to"/);
  });

  it('renders the activity table with 5 columns (Time, User, Event, Target, Metadata)', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/<th>Time<\/th>/);
    expect(APP_TEAM_ACTIVITY).toMatch(/<th>User<\/th>/);
    expect(APP_TEAM_ACTIVITY).toMatch(/<th>Event<\/th>/);
    expect(APP_TEAM_ACTIVITY).toMatch(/<th>Target<\/th>/);
    expect(APP_TEAM_ACTIVITY).toMatch(/<th>Metadata<\/th>/);
  });

  it('renders the per-user breakdown card (the top-users grid)', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/user-breakdown-grid/);
    expect(APP_TEAM_ACTIVITY).toMatch(/user-breakdown-card/);
    expect(APP_TEAM_ACTIVITY).toMatch(/Top users this week/);
  });

  it('renders event pills with color-coding (per event type)', () => {
    // The page has 12 event pill classes (signup, login,
    // profile, customer, building, bid, ai, crew, clock,
    // job, note, photo, default).
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-signup/);
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-bid/);
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-ai/);
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-clock/);
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-note/);
    expect(APP_TEAM_ACTIVITY).toMatch(/event-pill-photo/);
  });

  it('renders the pagination footer (Showing N of M + Next page link)', () => {
    expect(APP_TEAM_ACTIVITY).toMatch(/activity-footer/);
    expect(APP_TEAM_ACTIVITY).toMatch(/Showing/);
    expect(APP_TEAM_ACTIVITY).toMatch(/Next page/);
  });

  it('renders the team subnav with the Activity item active', () => {
    // The page is the "Activity" subtab; the subnav shows
    // the 4 team sub-pages with Activity marked active.
    expect(APP_TEAM_ACTIVITY).toMatch(/<nav class="team-subnav"/);
    expect(APP_TEAM_ACTIVITY).toMatch(/team-subnav-item active/);
    expect(APP_TEAM_ACTIVITY).toMatch(/>Activity</);
  });
});

// ============================================================================
// §5. Team subnav — Activity added to all 4 team sub-pages
// ============================================================================

describe('v2 M2+ H3a — team subnav (Activity item added to all 4 pages)', () => {
  it('app-team-roster has the Activity subnav item', () => {
    // The Activity item is the 2nd item in the subnav
    // (between Members and Crews per the §3.5 spec).
    expect(APP_TEAM_ROSTER).toMatch(
      /team-subnav-item[^"]*" href="\/app\/team\/activity">Activity</
    );
  });

  it('app-team-crews has the Activity subnav item', () => {
    expect(APP_TEAM_CREWS).toMatch(
      /team-subnav-item[^"]*" href="\/app\/team\/activity">Activity</
    );
  });

  it('app-team-service-providers has the Activity subnav item', () => {
    expect(APP_TEAM_SERVICE_PROVIDERS).toMatch(
      /Activity[\s\S]{0,80}\/app\/team\/activity/
    );
  });
});

// ============================================================================
// §6. Mount — index.ts reflects the H3a routes
// ============================================================================

describe('v2 M2+ H3a — index.ts mount (source-read)', () => {
  it('mounts the API + the page', () => {
    // The mount order: API first (the page depends on it),
    // page second.
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/app\/api\/team\/activity['"], apiTeamActivity\)/);
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/app\/team\/activity['"], appTeamActivity\)/);
  });

  it('imports the new route files at the top', () => {
    expect(INDEX_TS).toMatch(/import apiTeamActivity from ['"]\.\/routes\/api-team-activity['"]/);
    expect(INDEX_TS).toMatch(/import appTeamActivity from ['"]\.\/routes\/app-team-activity['"]/);
  });
});
