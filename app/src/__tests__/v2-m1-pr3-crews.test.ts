/**
 * Tests for the v2 M1 PR3 polish (2026-08-14) — Crews build-out.
 *
 * Per V2-M1.md §10.0 (Q4.1 + Q4.1a + Q4.2 + Q4.4 — all locked
 * 2026-08-14) + the author direction 2026-08-14 23:43 (Business+
 * Corporate tier gate):
 *
 *   PR3.1 — Schema + migrations:
 *     - 3 new tables: crews, crew_members, crew_membership_history
 *     - 1 new column: schedule_entries.crew_id
 *     - UNIQUE(user_id) on crew_members enforces Q4.1
 *     - ON DELETE SET NULL on crew_membership_history.crew_id
 *       preserves history across crew deletes
 *     - The 0038 + 0038b + 0039 migrations are all present
 *     - 3 composite indexes for the range-join queries
 *
 *   PR3.2 — UI + API:
 *     - app-team-crews.ts is a directory of CREWS (not members)
 *     - One card per crews row: color dot + name + lead badge
 *     - Create crew popup: name + 6-swatch picker + lead select
 *     - Crew detail popup: lead + stats + member list
 *     - Empty state: "Create your first crew" CTA
 *     - Tier gate: Business + Corporate
 *     - 6 API endpoints in api-crews.ts + api-team-leads.ts
 *
 *   PR3.3 — Range-join helper:
 *     - app/src/lib/crew-history.ts exports 3 helpers
 *
 * Source-read tests: the rendered HTML is the source of truth.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const SCHEMA_TS = join(__dirname, '..', 'db', 'schema.ts');
const INDEX_TS = join(__dirname, '..', 'index.ts');
const APP_TEAM_CREWS = join(__dirname, '..', 'routes', 'app-team-crews.ts');
const APP_TEAM_ROSTER = join(__dirname, '..', 'routes', 'app-team-roster.ts');
const APP_TEAM_DISPATCH = join(__dirname, '..', 'routes', 'app-schedule.ts');
const API_CREWS = join(__dirname, '..', 'routes', 'api-crews.ts');
const API_TEAM_LEADS = join(__dirname, '..', 'routes', 'api-team-leads.ts');
const CREW_HISTORY = join(__dirname, '..', 'lib', 'crew-history.ts');
const MIGRATION_0038 = join(__dirname, '..', '..', 'migrations', '0038_crews_and_members.sql');
const MIGRATION_0038B = join(__dirname, '..', '..', 'migrations', '0038b_crew_membership_history.sql');
const MIGRATION_0039 = join(__dirname, '..', '..', 'migrations', '0039_schedule_entries_crew_id.sql');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

function existsSync(p: string): boolean {
  try { readFileSync(p); return true; } catch { return false; }
}

// =============================================================================
// PR3.1 — Schema + migrations
// =============================================================================

describe('PR3.1 — schema + migrations', () => {
  it('migration 0038_crews_and_members.sql exists', () => {
    expect(existsSync(MIGRATION_0038)).toBe(true);
  });

  it('migration 0038 creates the crews table', () => {
    const m = readSrc(MIGRATION_0038);
    expect(m).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? crews\s*\(/);
    expect(m).toMatch(/name TEXT NOT NULL/);
    expect(m).toMatch(/default_lead_user_id TEXT REFERENCES user\(id\) ON DELETE SET NULL/);
    expect(m).toMatch(/color TEXT/);
  });

  it('migration 0038 creates the crew_members table with UNIQUE(user_id)', () => {
    const m = readSrc(MIGRATION_0038);
    expect(m).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? crew_members\s*\(/);
    expect(m).toMatch(/UNIQUE\(user_id\)/);
    expect(m).toMatch(/role TEXT NOT NULL DEFAULT 'member' CHECK \(role IN \('lead', 'member'\)\)/);
  });

  it('migration 0038 creates the 3 indexes (org + crew + org of members)', () => {
    const m = readSrc(MIGRATION_0038);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_crews_org/);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_crew_members_crew/);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_crew_members_org/);
  });

  it('migration 0038 does NOT seed a default crew (Q4.4: empty on launch)', () => {
    const m = readSrc(MIGRATION_0038);
    // No INSERT statements — just structural schema changes
    expect(m).not.toMatch(/INSERT INTO crews/);
    expect(m).not.toMatch(/INSERT INTO crew_members/);
  });

  it('migration 0038b_crew_membership_history.sql exists', () => {
    expect(existsSync(MIGRATION_0038B)).toBe(true);
  });

  it('migration 0038b uses ON DELETE SET NULL on crew_id (preserve history across crew deletes)', () => {
    const m = readSrc(MIGRATION_0038B);
    expect(m).toMatch(/crew_id TEXT REFERENCES crews\(id\) ON DELETE SET NULL/);
  });

  it('migration 0038b creates the 2 composite indexes for range-join queries', () => {
    const m = readSrc(MIGRATION_0038B);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_crew_membership_history_user\s+ON crew_membership_history \(org_id, user_id, left_at\)/);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_crew_membership_history_crew\s+ON crew_membership_history \(org_id, crew_id, joined_at\)/);
  });

  it('migration 0038b allows left_at NULL (currently active membership)', () => {
    const m = readSrc(MIGRATION_0038B);
    expect(m).toMatch(/left_at INTEGER/);
    // No NOT NULL on left_at
    expect(m).not.toMatch(/left_at INTEGER NOT NULL/);
  });

  it('migration 0039_schedule_entries_crew_id.sql exists', () => {
    expect(existsSync(MIGRATION_0039)).toBe(true);
  });

  it('migration 0039 adds the crew_id column (nullable, no FK in v1)', () => {
    const m = readSrc(MIGRATION_0039);
    expect(m).toMatch(/ALTER TABLE schedule_entries ADD COLUMN crew_id TEXT/);
    // No FK constraint in v1 (soft pointer)
    expect(m).not.toMatch(/ADD COLUMN crew_id.*REFERENCES/);
  });

  it('migration 0039 recreates the crew indexes for both new + legacy columns', () => {
    const m = readSrc(MIGRATION_0039);
    expect(m).toMatch(/DROP INDEX IF EXISTS idx_schedule_entries_crew/);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_schedule_entries_crew\s+ON schedule_entries \(org_id, crew_id, start_at\)/);
    expect(m).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? idx_schedule_entries_crew_user\s+ON schedule_entries \(org_id, crew_user_id, start_at\)/);
  });

  it('schema.ts defines the 3 new exports + the schedule_entries.crewId column', () => {
    const s = readSrc(SCHEMA_TS);
    expect(s).toMatch(/export const crews = sqliteTable\(\s*'crews'/);
    expect(s).toMatch(/export const crewMembers = sqliteTable\(\s*'crew_members'/);
    expect(s).toMatch(/export const crewMembershipHistory = sqliteTable\(\s*'crew_membership_history'/);
    expect(s).toMatch(/crewId: text\('crew_id'\)/);
  });

  it('schema.ts crew_members has the UNIQUE(user_id) constraint via uniqueIndex', () => {
    const s = readSrc(SCHEMA_TS);
    expect(s).toMatch(/userUnique: uniqueIndex\('crew_members_user_unique'\)\.on\(t\.userId\)/);
  });
});

// =============================================================================
// PR3.2 — UI (app-team-crews.ts)
// =============================================================================

describe('PR3.2 — app-team-crews.ts is a directory of CREWS (not members)', () => {
  const src = readSrc(APP_TEAM_CREWS);

  it('the h1 is "Crews" (not "Crew")', () => {
    expect(src).toMatch(/<h1[^>]*>Crews<\/h1>/);
    expect(src).not.toMatch(/<h1[^>]*>Crew<\/h1>/);
  });

  it('renders the page-head action: "+ New crew"', () => {
    expect(src).toMatch(/\+ New crew/);
  });

  it('renders 2 page-head action buttons: New crew + Open dispatch', () => {
    expect(src).toMatch(/Open dispatch/);
  });

  it('renders the 3-cell "This week" stats card (Active crews / Members / Jobs scheduled)', () => {
    expect(src).toMatch(/Active crews/);
    expect(src).toMatch(/Members/);
    expect(src).toMatch(/Jobs scheduled this week/);
  });

  it('renders one card per crew with color dot + name + lead badge', () => {
    expect(src).toMatch(/class="crew-card"/);
    expect(src).toMatch(/class="crew-card-color"/);
    expect(src).toMatch(/class="crew-card-name"/);
    expect(src).toMatch(/class="crew-card-lead-badge"/);
  });

  it('renders the 2x3 stat grid per card (Members / Jobs per wk / Hours per wk)', () => {
    expect(src).toMatch(/Members/);
    expect(src).toMatch(/Jobs \/ wk/);
    expect(src).toMatch(/Hours \/ wk/);
  });

  it('renders the empty state with "No crews yet" + "Create your first crew" CTA', () => {
    expect(src).toMatch(/No crews yet/);
    expect(src).toMatch(/Create your first crew/);
  });

  it('has :focus-visible accessibility on the crew card', () => {
    expect(src).toMatch(/\.crew-card:focus-visible\s*\{/);
    expect(src).toMatch(/outline:\s*2px solid/);
  });

  it('renders the Create crew popup (name + 6 color swatches + lead select)', () => {
    expect(src).toMatch(/id="newCrewModal"/);
    expect(src).toMatch(/id="newCrewForm"/);
    // 6 swatches (the CREW_COLOR_SWATCHES array)
    expect((src.match(/class="crew-color-swatch"/g) || []).length).toBe(0); // rendered at runtime, not in source
    // The array is in the source
    expect(src).toMatch(/CREW_COLOR_SWATCHES/);
    expect((src.match(/hex: '#[0-9A-F]{6}'/g) || []).length).toBe(6);
  });

  it('renders the Crew detail popup (lead + members + delete)', () => {
    expect(src).toMatch(/id="crewDetailModal"/);
    expect(src).toMatch(/data-detail="members-list"/);
    expect(src).toMatch(/data-detail="delete"/);
  });

  it('tier gate: Business + Corporate (per author direction 2026-08-14 23:43)', () => {
    expect(src).toMatch(/hasTierAtLeast\(tier, 'business'\)/);
    // Should NOT be the old Corporate-only gate
    expect(src).not.toMatch(/hasTierAtLeast\(tier, 'corporate'\)/);
  });

  it('uses renderUpgradeStub for lower tiers', () => {
    expect(src).toMatch(/renderUpgradeStub\(\{/);
    expect(src).toMatch(/requiredTier: 'business'/);
  });
});

// =============================================================================
// PR3.2 — API endpoints
// =============================================================================

describe('PR3.2 — 6 new API endpoints', () => {
  const api = readSrc(API_CREWS);
  const leads = readSrc(API_TEAM_LEADS);
  const idx = readSrc(INDEX_TS);

  it('api-crews.ts exports the POST /api/crews handler (create)', () => {
    expect(api).toMatch(/crewsApi\.post\(['"]\/['"]/);
  });

  it('api-crews.ts exports the GET /api/crews/:id handler (detail)', () => {
    expect(api).toMatch(/crewsApi\.get\(['"]\/:id['"]/);
  });

  it('api-crews.ts exports the DELETE /api/crews/:id handler (delete)', () => {
    expect(api).toMatch(/crewsApi\.delete\(['"]\/:id['"]/);
  });

  it('api-crews.ts exports the POST /api/crews/:id/members handler (add)', () => {
    expect(api).toMatch(/crewsApi\.post\(['"]\/:id\/members['"]/);
  });

  it('api-crews.ts exports the DELETE /api/crews/:id/members/:userId handler (remove)', () => {
    expect(api).toMatch(/crewsApi\.delete\(['"]\/:id\/members\/:userId['"]/);
  });

  it('api-crews.ts exports the POST /api/crews/:id/members/swap handler (hot-swap)', () => {
    expect(api).toMatch(/crewsApi\.post\(['"]\/:id\/members\/swap['"]/);
  });

  it('api-crews.ts catches UNIQUE violations and returns 409 already_in_crew (Q4.1)', () => {
    expect(api).toMatch(/UNIQUE/i);
    expect(api).toMatch(/already_in_crew/);
  });

  it('api-team-leads.ts exports the GET /crew-members-for-lead handler', () => {
    expect(leads).toMatch(/teamLeadsApi\.get\(['"]\/crew-members-for-lead['"]/);
  });

  it('all api-crews endpoints use requireAuth (org-scoped)', () => {
    expect(api).toMatch(/crewsApi\.use\(['"]\*['"], requireAuth\)/);
  });

  it('index.ts mounts the new routes', () => {
    expect(idx).toMatch(/app\.route\(['"]\/api\/crews['"], apiCrews\)/);
    expect(idx).toMatch(/app\.route\(['"]\/api\/team['"], apiTeamLeads\)/);
  });
});

// =============================================================================
// PR3.3 — Range-join helper
// =============================================================================

describe('PR3.3 — crew-history.ts range-join helper', () => {
  const src = readSrc(CREW_HISTORY);

  it('exports the 3 helpers: getMembersAtTime, getCurrentMembers, getUserHistory', () => {
    expect(src).toMatch(/export async function getMembersAtTime\(/);
    expect(src).toMatch(/export async function getCurrentMembers\(/);
    expect(src).toMatch(/export async function getUserHistory\(/);
  });

  it('getMembersAtTime queries the right tables + uses the right where clause', () => {
    expect(src).toMatch(/from\(schema\.crewMembershipHistory\)/);
    expect(src).toMatch(/lte\(schema\.crewMembershipHistory\.joinedAt, new Date\(atMs\)\)/);
    // The OR clause for the "still active OR not yet left" check
    expect(src).toMatch(/isNull\(schema\.crewMembershipHistory\.leftAt\)/);
    expect(src).toMatch(/sql`\$\{schema\.crewMembershipHistory\.leftAt\} > \$\{atMs\}`/);
  });

  it('getCurrentMembers is a thin wrapper around getMembersAtTime with Date.now()', () => {
    expect(src).toMatch(/getCurrentMembers[\s\S]{0,300}Date\.now\(\)/);
  });

  it('LEFT JOINs to user for the name + email (single roundtrip)', () => {
    expect(src).toMatch(/leftJoin\(schema\.user, eq\(schema\.user\.id, schema\.crewMembershipHistory\.userId\)\)/);
  });

  it('sorts the result by joinedAt ASC (oldest members first — historical order)', () => {
    expect(src).toMatch(/orderBy\(asc\(schema\.crewMembershipHistory\.joinedAt\)\)/);
  });
});

// =============================================================================
// PR3.6 — Parent cream card + Roster chip + Dispatch filter
// (the deferred items from the user's "take care of this" message
// 2026-08-14 23:59)
// =============================================================================

describe('PR3.6a — Crews page has a parent cream card wrapper', () => {
  const src = readSrc(APP_TEAM_CREWS);

  it('wraps the page body in a .cream-card parent (per author direction 2026-08-14 23:59)', () => {
    expect(src).toMatch(/<div class="cream-card" style="margin-bottom:24px;">/);
  });

  it('the parent cream card contains BOTH the stats section AND the crews section', () => {
    // The "This week" stats + "Your crews" both go INSIDE the
    // parent cream card (not as separate top-level sections).
    // Use specific markers (h2 text inside the rendered HTML, not
    // the JSDoc comment).
    const parentCardIdx = src.indexOf('<div class="cream-card" style="margin-bottom:24px;">');
    const statsIdx = src.indexOf('<h2 style="margin-top:0;">This week');
    const crewsIdx = src.indexOf('<h2 style="margin:0;">Your crews');
    expect(parentCardIdx).toBeGreaterThan(0);
    expect(statsIdx).toBeGreaterThan(parentCardIdx);
    expect(crewsIdx).toBeGreaterThan(statsIdx);
    // Both sections are inside the same parent cream card — the
    // closing </div> for the parent comes AFTER the crews section.
    const parentCloseIdx = src.indexOf('</div>\n  </div>', parentCardIdx);
    expect(crewsIdx).toBeLessThan(parentCloseIdx + 50);
  });

  it('the inner stats section uses .cream-card-sm (per the v0.7.10 nested pattern)', () => {
    expect(src).toMatch(/<div class="cream-card-sm" style="margin-bottom:16px;">/);
  });
});

describe('PR3.6b — Roster chip shows each member\'s current crew (Q4.5)', () => {
  const src = readSrc(APP_TEAM_ROSTER);

  it('queries crew_members + crews to build the per-member crew map', () => {
    expect(src).toMatch(/from\(schema\.crewMembers\)/);
    expect(src).toMatch(/innerJoin\(schema\.crews, eq\(schema\.crews\.id, schema\.crewMembers\.crewId\)\)/);
    expect(src).toMatch(/where\(eq\(schema\.crewMembers\.orgId, org\.id\)\)/);
  });

  it('builds a crewByUserId map for O(1) lookup per member', () => {
    expect(src).toMatch(/const crewByUserId: Record<string, \{ id: string; name: string; color: string \| null \}> = \{\};/);
  });

  it('renders the chip ONLY for crew-type members (gated by members.type)', () => {
    expect(src).toMatch(/m\.type === 'crew'/);
    expect(src).toMatch(/On: \$\{escape\(m\.crew\.name\)\}/);
    expect(src).toMatch(/Not in a crew/);
  });

  it('active chip links to the crew detail popup (href="/app/team/crews?crew=:id")', () => {
    expect(src).toMatch(/href="\/app\/team\/crews\?crew=\$\{encodeURIComponent\(m\.crew\.id\)\}"/);
  });

  it('empty state chip says "Not in a crew" (not "On:")', () => {
    expect(src).toMatch(/Not in a crew/);
  });

  it('CSS includes the .team-member-crew-chip + .team-member-crew-color + .team-member-crew-chip-none', () => {
    expect(src).toMatch(/\.team-member-crew-chip\s*\{/);
    expect(src).toMatch(/\.team-member-crew-color\s*\{/);
    expect(src).toMatch(/\.team-member-crew-chip-none\s*\{/);
  });
});

describe('PR3.6c — Dispatch filter: "Filter by crew" dropdown (Q4.4)', () => {
  const src = readSrc(APP_TEAM_DISPATCH);

  it('reads the ?crew=:id query param', () => {
    expect(src).toMatch(/const crewFilter = c\.req\.query\('crew'\) \?\? ''/);
  });

  it('filters schedule_entries by crewId when the param is set', () => {
    // The filter logic: when crewFilter is set, only show entries
    // where r.e.crewId === crewFilter.
    expect(src).toMatch(/if \(crewFilter && r\.e\.crewId !== crewFilter\) return false/);
  });

  it('renders the dropdown in the filter bar (a native <select> in a form)', () => {
    expect(src).toMatch(/<form method="get" action="\$\{basePath\}" class="dispatch-crew-filter">/);
    expect(src).toMatch(/<select id="dispatch-crew-select" name="crew"/);
  });

  it('includes an "All crews" option (empty value) + one option per crew', () => {
    expect(src).toMatch(/<option value="">All crews<\/option>/);
    expect(src).toMatch(/crews\.map\(\(c\) => `<option value="\$\{escapeAttr\(c\.id\)\}"/);
  });

  it('preserves the selected crew via the selected attribute', () => {
    expect(src).toMatch(/c\.id === crewFilter \? ' selected' : ''/);
  });

  it('shows a "Clear" link when a crew is selected', () => {
    expect(src).toMatch(/\$\{crewFilter \? `<a class="dispatch-crew-clear"/);
  });

  it('preserves the from (week anchor) via a hidden input (empty when unset)', () => {
    // v0.10.25 (M3.5 polish 12.1) — fromQuery is now typed `number | null`,
    // and renders as '' when null (instead of the old "NaN" string when
    // ?from= was missing). The form action still carries the operator's
    // week anchor when they re-submit; the empty case is correct.
    expect(src).toMatch(/<input type="hidden" name="from" value="\$\{fromQuery \?\? ''\}"/);
  });

  it('tier gate: Business + Corporate (per author direction 2026-08-14 23:43)', () => {
    expect(src).toMatch(/hasTierAtLeast\(tier, 'business'\)/);
    // The old Corporate-only gate is removed
    expect(src).not.toMatch(/hasTierAtLeast\(tier, 'corporate'\)/);
  });
});
