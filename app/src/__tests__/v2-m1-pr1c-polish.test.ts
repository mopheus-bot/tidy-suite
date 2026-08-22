/**
 * Tests for the v2 M1 PR1c polish (2026-08-14).
 *
 * The Team Overview at /app/team — applies the dashboard visual
 * identity AND replaces the v0.7.10-era "Crew + dispatch" placeholder
 * with 2 new real widgets (Clocked in now + This week), AND adds
 * the 30s JS poll for the clocked-in-now count. Per V2-M1.md §1.2 +
 * §10.0 (locked Q1.1 + Q1.2 + Q15):
 *
 *   Widget 1: Team stats (existing, add icon-circle)
 *   Widget 2: Clocked in now (NEW — replaces "Crew + dispatch"
 *             placeholder. Reads time_entries WHERE clockOutAt IS
 *             NULL. The count badge + list update via 30s JS poll
 *             via /app/api/team/clock-status. The cream-card-sm
 *             has `data-clock-poll-widget` for the IIFE.)
 *   Widget 3: This week (NEW — total hours Mon–Sun + pending
 *             timesheet approvals. Uses time_entries.approvedAt
 *             column from migration 0036 (Q1.2).)
 *   Widget 4: Recent members (existing, add icon-circle)
 *
 * Plus the page-head buttons swap + TEAM_SUBTABS description
 * update (locked Q15).
 *
 * Why source-read tests: the rendered HTML is the source of truth.
 * A refactor that silently drops one of the 2 new widgets, reverts
 * the icon-circle count, slips the .btn-primary class back into
 * the page-head, or removes the data-clock-poll-widget attribute
 * fails fast on these tests.
 *
 * The regex `<div class="cream-card-sm[^>]*>` matches BOTH
 * `<div class="cream-card-sm">` AND `<div class="cream-card-sm" data-...>`
 * (the Clocked in now widget has a data-clock-poll-widget attribute
 * for the 30s JS poll). The `[...]` captures any extra attributes
 * before the closing `>`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const TEAM_OVERVIEW = join(__dirname, '..', 'routes', 'app-team-overview.ts');
const TEAM_CREWS = join(__dirname, '..', 'routes', 'app-team-crews.ts'); // not edited, but used as a baseline for the week-window logic
const ENDPOINT = join(__dirname, '..', 'routes', 'api-team-clock-status.ts');
const INDEX_TS = join(__dirname, '..', '..', 'src', 'index.ts');
const SCHEMA_TS = join(__dirname, '..', 'db', 'schema.ts');
const MIGRATION_0036 = join(__dirname, '..', '..', 'migrations', '0036_time_entries_approved_at.sql');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// 4 icon-circles — one per cream-card-sm child
// =============================================================================

describe('Team Overview has 4 .icon-circle elements (v2-M1.PR1c)', () => {
  const src = readSrc(TEAM_OVERVIEW);

  it('renders 4 .icon-circle elements (one per cream-card-sm child)', () => {
    const iconCircleCount = (src.match(/<span class="icon-circle"/g) || []).length;
    expect(iconCircleCount).toBe(4);
  });

  it('uses the 40x40 inline override on all 4 icon-circles', () => {
    const overrideCount = (src.match(/style="width:40px;height:40px;align-self:center;"/g) || []).length;
    expect(overrideCount).toBe(4);
  });

  it('inlines 4 Heroicons SVGs (24x24 each)', () => {
    const svgCount = (src.match(/<svg style="width:24px;height:24px;"/g) || []).length;
    expect(svgCount).toBe(4);
  });

  it('inlines the 4 Heroicons paths (users / play-circle / chart-bar / user-plus)', () => {
    // 1. users (Team stats)
    expect((src.match(/M15 19\.128a9\.38 9\.38 0 0 0 2\.625\.372/g) || []).length).toBeGreaterThanOrEqual(1);
    // 2. play-circle (Clocked in now)
    expect((src.match(/M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M15\.91 11\.672a\.375\.375 0 0 1 0 \.656l-5\.603/g) || []).length).toBeGreaterThanOrEqual(1);
    // 3. chart-bar (This week)
    expect((src.match(/M3 13\.125C3 12\.504 3\.504 12 4\.125 12h2\.25/g) || []).length).toBeGreaterThanOrEqual(1);
    // 4. user-plus (Recent members)
    expect((src.match(/M10 18v-1\.5a3 3 0 0 1 3-3h1\.5a3 3 0 0 1 3 3V18M10 18h7\.5/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});

// =============================================================================
// Page-head buttons — same dashboard visual swap as PR1a + PR1b
// =============================================================================

describe('Team Overview page-head uses the dashboard buttons (v2-M1.PR1c)', () => {
  const src = readSrc(TEAM_OVERVIEW);

  it('+ Invite Teammate uses .dash-empty-cta (lavender-pill, NOT .btn-primary)', () => {
    // v2 M3.5 (2026-08-19) — the deep-link token flipped from
    // `?invite=1` (which the entity-popup infra silently ignored,
    // so the popup never opened) to `?invite=new` (the canonical
    // "open create mode" token the infra recognizes). The CTA
    // visual stayed .dash-empty-cta (the PR1c lavender-pill swap
    // is unchanged).
    // v0.10.43 (2026-08-22) — Camel Case (Title Case per the
    // 2026-08-22 UI cleanup): "Invite Teammate" not "Invite teammate".
    expect(src).toMatch(/<a class="dash-empty-cta" href="\/app\/team\/roster\?invite=new">\+\s*Invite Teammate<\/a>/);
    expect(src).not.toMatch(/<a class="dash-empty-cta" href="\/app\/team\/roster\?invite=1">\+\s*Invite Teammate<\/a>/);
    expect(src).not.toMatch(/<a class="btn btn-primary" href="\/app\/team\/roster\?invite=new">\+\s*Invite Teammate<\/a>/);
  });

  it('View Roster uses .dash-btn-ghost (NOT .btn)', () => {
    // v0.10.43 (2026-08-22) — Camel Case.
    expect(src).toMatch(/<a class="dash-btn-ghost" href="\/app\/team\/roster">View Roster<\/a>/);
    expect(src).not.toMatch(/<a class="btn" href="\/app\/team\/roster">View Roster<\/a>/);
  });
});

// =============================================================================
// 4 widget titles — the new 4 widgets per V2-M1.md §1.2
// =============================================================================

describe('Team Overview has the 4 V2-M1 widget titles (v2-M1.PR1c)', () => {
  const src = readSrc(TEAM_OVERVIEW);

  it('Widget 1: "Team" (existing, kept from v0.7.x)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title">Team<\/h2>/);
  });

  it('Widget 2: "Clocked in now" (NEW — replaces "Crew + dispatch" placeholder)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title">Clocked in now<\/h2>/);
  });

  it('Widget 3: "This week" (NEW — also replaces "Crew + dispatch" placeholder)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title">This week<\/h2>/);
  });

  it('Widget 4: "Recent members" (existing, kept from v0.7.x)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title"[^>]*>Recent members<\/h2>/);
  });

  it('"Crew + dispatch" placeholder is GONE (replaced with Clocked in now + This week)', () => {
    // v0.7.x shipped a "Coming in v3 M3" placeholder.
    expect(src).not.toMatch(/<h2 class="overview-section-title"[^>]*>Crew \+ dispatch<\/h2>/);
    expect(src).not.toMatch(/Crew building \+ dispatch \+ timesheets ship with the V3 M3 follow-ups/);
  });

  it('Clocked in now widget has the 30s JS poll hook (data-clock-poll-widget)', () => {
    // The IIFE in page.ts queries this attribute. Removing it
    // would break the live polling silently.
    expect(src).toMatch(/<div class="cream-card-sm" data-clock-poll-widget>/);
  });
});

// =============================================================================
// 2 new render functions are defined
// =============================================================================

describe('Team Overview defines the 2 new render functions (v2-M1.PR1c)', () => {
  const src = readSrc(TEAM_OVERVIEW);

  it('defines renderClockedInNow', () => {
    expect(src).toMatch(/function renderClockedInNow\(/);
  });

  it('defines renderThisWeek', () => {
    expect(src).toMatch(/function renderThisWeek\(/);
  });

  it('both new render functions are called from the body', () => {
    expect(src).toMatch(/\$\{clockedInHtml\}/);
    expect(src).toMatch(/\$\{thisWeekHtml\}/);
  });
});

// =============================================================================
// 30s JS poll — the IIFE in page.ts
// =============================================================================

describe('The 30s JS poll IIFE is in page.ts (Q1.1)', () => {
  const src = readSrc(PAGE_TS);

  it('defines a setInterval for 30s on the data-clock-poll-widget element', () => {
    // The IIFE polls the endpoint every 30s. The setInterval
    // value is 30000 (ms).
    expect(src).toMatch(/setInterval\(poll, 30000\)/);
  });

  it('IIFE fetches /app/api/team/clock-status', () => {
    expect(src).toMatch(/fetch\(['"`]\/app\/api\/team\/clock-status['"`]/);
  });

  it('IIFE updates the [data-clock-count] + [data-clock-list] elements', () => {
    expect(src).toMatch(/\[data-clock-count\]/);
    expect(src).toMatch(/\[data-clock-list\]/);
  });

  it('IIFE is gated on the widget being present (no-op on other pages)', () => {
    // The IIFE early-returns if the widget is not on the page.
    expect(src).toMatch(/if \(!widget\) return;/);
  });
});

// =============================================================================
// New endpoint: /app/api/team/clock-status
// =============================================================================

describe('The clock-status endpoint is defined (v2-M1.PR1c, Q1.1)', () => {
  const endpointSrc = readSrc(ENDPOINT);
  const indexSrc = readSrc(INDEX_TS);

  it('endpoint file defines a Hono route at GET / with requireAuth', () => {
    expect(endpointSrc).toMatch(/apiTeamClockStatus\.use\('\*', requireAuth\)/);
    expect(endpointSrc).toMatch(/apiTeamClockStatus\.get\(['"`]\/['"`]/);
  });

  it('endpoint queries time_entries JOIN user WHERE clockOutAt IS NULL', () => {
    expect(endpointSrc).toMatch(/isNull\(schema\.timeEntries\.clockOutAt\)/);
    expect(endpointSrc).toMatch(/innerJoin\(schema\.user/);
  });

  it('endpoint returns { count, entries: [{userId, name, clockInAt}] }', () => {
    expect(endpointSrc).toMatch(/return c\.json\(\{\s*count:/);
    expect(endpointSrc).toMatch(/entries:/);
    expect(endpointSrc).toMatch(/clockInAt:/);
  });

  it('endpoint is mounted in app/src/index.ts', () => {
    // Per the v0.7.10 lesson, the file path is grep-verified.
    expect(indexSrc).toMatch(/app\.route\(['"`]\/app\/api\/team\/clock-status['"`], apiTeamClockStatus\)/);
  });
});

// =============================================================================
// New migration 0036: time_entries.approved_at
// =============================================================================

describe('Migration 0036 adds time_entries.approved_at (v2-M1.PR1c, Q1.2)', () => {
  it('migration file exists at app/migrations/0036_time_entries_approved_at.sql', () => {
    // The migration is a real file on disk.
    const migrationSrc = readSrc(MIGRATION_0036);
    expect(migrationSrc).toMatch(/ALTER TABLE time_entries ADD COLUMN approved_at INTEGER/);
  });

  it('schema.ts includes the new approvedAt column', () => {
    const schemaSrc = readSrc(SCHEMA_TS);
    expect(schemaSrc).toMatch(/approvedAt:\s+integer\(['"]approved_at['"],\s+\{\s+mode:\s+['"]timestamp_ms['"]\s+\}\)/);
  });
});

// =============================================================================
// TEAM_SUBTABS description — locked Q15
// =============================================================================

describe('TEAM_SUBTABS Overview description is updated (v2-M1.PR1c, locked Q15)', () => {
  const src = readSrc(PAGE_TS);

  it('Overview subtab description mentions "Clocked in now" + "this week\'s hours"', () => {
    // The PR1c edit changes:
    //   'The section home. Clocked-in crews + pending timesheets.'
    // to:
    //   "The section home. Clocked in now, this week's hours, and recent members."
    expect(src).toMatch(
      /\{ label: 'Overview',\s+href: '\/app\/team',\s+description: "The section home\. Clocked in now, this week's hours, and recent members\." \}/
    );
  });

  it('does NOT use the stale "Clocked-in crews + pending timesheets" description', () => {
    expect(src).not.toMatch(/description: 'The section home\. Clocked-in crews \+ pending timesheets\.'/);
  });
});

// =============================================================================
// Wrong-file contract (V2-M1.md §0.6 — the v0.7.10 lesson)
// =============================================================================

describe('PR1c wrong-file contract: no other route handler is touched', () => {
  it('app-team-crews.ts (V2 M3 read-only directory) is not edited in PR1c', () => {
    // The Crews page is a different surface (V2 M3 directory).
    // PR1c touches only the Team Overview. The Crews page is
    // not in PR1c scope.
    const crewsSrc = readSrc(TEAM_CREWS);
    // The Crews page does NOT have the new 4 cream-card-sm
    // children or the icon-circles that PR1c adds.
    const childCount = (crewsSrc.match(/<div class="cream-card-sm[^>]*>/g) || []).length;
    // The Crews page has its own structure (1 cream-card).
    expect(childCount).toBeLessThan(3);
    const iconCircleCount = (crewsSrc.match(/<span class="icon-circle"/g) || []).length;
    expect(iconCircleCount).toBe(0);
  });
});
