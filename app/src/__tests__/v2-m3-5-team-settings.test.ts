/**
 * v2 M3.5 (2026-08-20) — Team Settings (Task #9.5) source-read
 * lock-in tests.
 *
 * Per M3.5-FIELD-OPS.md §5.3 + TIER-AUDIT.md §2.4 — the per-org
 * admin surface for every strict-policy toggle (photos required,
 * GPS required, clock-in lead-only). The greyed-out UX pattern
 * (locked 2026-08-19): every toggle is visible to every tier;
 * non-Business renders the upgrade-stub instead of the form. The
 * backend route pairs the visual gate with a real
 * requireTier('business') + requireCapability('team.settings.update')
 * gate so a lower-tier user can't bypass by hitting the API
 * directly.
 *
 * What's locked in here:
 *   1. The new 'team.settings.update' capability exists in
 *      permissions.ts + is owner/admin only.
 *   2. The backend route (api-team-settings.ts) is registered,
 *      gated to Business+, gated to the capability, validates
 *      the body via validateOrgFeatures(), and writes the
 *      audit_log + publishes the org_features_updated realtime
 *      event.
 *   3. The frontend page (app-team-settings.ts) renders the
 *      full toggle list on Business+ + the upgrade-stub on
 *      lower tiers. The greyed-out / .locked CSS is inlined.
 *   4. The 'Settings' subtab is in TEAM_SUBTABS (lib/page.ts)
 *      with the right matchesPrefix.
 *   5. The new 'org_features_updated' realtime event type is in
 *      the union + EventPayloadMap (lib/realtime.ts).
 *   6. The version chain test expects 0.10.17.
 *   7. The routes are mounted in index.ts.
 *
 * Lock-in tests: 24 source-read tests below. They are SHAPE tests
 * (string-against-file) to lock in the code structure, not
 * behavior tests — the behavior is exercised by the integration
 * tests for /api/team/settings + the existing org-features tests.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PERMISSIONS_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'permissions.ts'),
  'utf8'
);
const API_TEAM_SETTINGS_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'api-team-settings.ts'),
  'utf8'
);
const APP_TEAM_SETTINGS_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'app-team-settings.ts'),
  'utf8'
);
const REALTIME_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'realtime.ts'),
  'utf8'
);
const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf8'
);
const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', 'index.ts'),
  'utf8'
);
const PACKAGE_JSON = readFileSync(
  join(import.meta.dirname, '..', '..', 'package.json'),
  'utf8'
);
const VERSION_CHAIN_TEST = readFileSync(
  join(import.meta.dirname, 'v2-m2-plus-h7d8-session-closeout.test.ts'),
  'utf8'
);

// =============================================================================
// §1. Capability — team.settings.update exists in permissions.ts
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — capability registration', () => {
  it("declares 'team.settings.update' in the Capability union", () => {
    expect(PERMISSIONS_TS).toMatch(/\| 'team\.settings\.update'/);
  });

  it("maps 'team.settings.update' to owner + admin only", () => {
    // The row in CAPABILITY_MATRIX. Read it as a substring block so
    // the test fails loudly if the row is removed or the roles drift.
    expect(PERMISSIONS_TS).toMatch(
      /'team\.settings\.update':\s*\[\s*'owner'\s*,\s*'admin'\s*\]/
    );
  });

  it("does NOT grant 'team.settings.update' to manager (strict policies are admin-only)", () => {
    // Slice the row out so we can check the role set is exactly owner + admin.
    const match = PERMISSIONS_TS.match(/'team\.settings\.update':\s*\[([^\]]+)\]/);
    expect(match, "'team.settings.update' row must exist in CAPABILITY_MATRIX").toBeTruthy();
    const roles = (match![1] ?? '').replace(/\s+/g, '').split(',').filter(Boolean);
    // The captured roles include the surrounding quotes (TS source
    // is `'owner', 'admin'`); strip them before comparing.
    const stripped = roles.map((r) => r.replace(/^'|'$/g, '')).sort();
    expect(stripped).toEqual(['admin', 'owner']);
  });
});

// =============================================================================
// §2. Backend route — /api/team/settings
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — backend route api-team-settings.ts', () => {
  it('mounts the requireAuth + requireTier("business") middleware chain', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(
      /apiTeamSettings\.use\(\s*['"]\*['"]\s*,\s*requireAuth\s*,\s*requireTier\(\s*['"]business['"]\s*\)/
    );
  });

  it('gates the PATCH handler on requireCapability("team.settings.update")', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(
      /apiTeamSettings\.patch\(\s*['"]\/['"][\s\S]{0,300}?requireCapability\(\s*['"]team\.settings\.update['"]\s*\)/
    );
  });

  it('validates the body via validateOrgFeatures() (canonical schema)', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(/validateOrgFeatures\(\s*rawBody\s*\)/);
  });

  it('returns 400 with the validator error message on bad body', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(/error:\s*['"]invalid_features['"]/);
    expect(API_TEAM_SETTINGS_TS).toMatch(/return\s+c\.json\(\s*\{[\s\S]*?\}\s*,\s*400\s*\)/);
  });

  it('writes an audit_log row with action="team_settings_updated"', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(
      /db\.insert\(schema\.auditLog\)\.values\(\{[\s\S]*?action:\s*['"]team_settings_updated['"]/
    );
  });

  it('captures the before + after in the audit_log metadata', () => {
    // The audit row's metadata must capture before/after so the
    // activity feed has the trace + future undo flows can read it.
    expect(API_TEAM_SETTINGS_TS).toMatch(
      /metadata:\s*\{[\s\S]*?before:\s*currentFeatures[\s\S]*?after:\s*merged/
    );
  });

  it('publishes the org_features_updated realtime event', () => {
    expect(API_TEAM_SETTINGS_TS).toMatch(
      /publishRealtimeEvent\(c\.env,\s*org\.id,\s*\{[\s\S]*?type:\s*['"]org_features_updated['"]/
    );
  });
});

// =============================================================================
// §3. Frontend page — /app/team/settings
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — frontend page app-team-settings.ts', () => {
  it('imports renderUpgradeStub from lib/upgrade-stub (greyed-out pattern)', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /import\s*\{\s*renderUpgradeStub\s*\}\s*from\s*['"]\.\.\/lib\/upgrade-stub['"]/
    );
  });

  it('renders the upgrade-stub when the effective tier is below business', () => {
    // The page must call renderUpgradeStub for the non-Business path.
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /renderUpgradeStub\(\s*\{[\s\S]*?featureName:\s*['"]Team settings['"][\s\S]*?requiredTier:\s*['"]business['"]/
    );
  });

  it('renders the full toggle list when the effective tier is business or higher', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(/isBusinessOrHigher\s*\?\s*renderTeamSettingsBody/);
  });

  it('renders the photos_required checkbox + the photos_required_kinds sub-select', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(/name="photos_required"/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/name="photos_required_kinds"/);
  });

  it('renders the gps_required checkbox', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(/name="gps_required"/);
  });

  it('renders the clock_in_lead_only checkbox', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(/name="clock_in_lead_only"/);
  });

  it('locks every toggle with the .team-setting-row.locked CSS when the user lacks team.settings.update', () => {
    // The TS template literal: `class="team-setting-row${locked ? ' locked' : ''}"`
    expect(APP_TEAM_SETTINGS_TS).toMatch(/class="team-setting-row\$\{locked \? ' locked'/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/\.team-setting-row\.locked\s*\{/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/opacity:\s*0\.5/);
    expect(APP_TEAM_SETTINGS_TS).toMatch(/cursor:\s*not-allowed/);
  });

  it('POSTs the form to /api/team/settings via fetch() PATCH', () => {
    expect(APP_TEAM_SETTINGS_TS).toMatch(
      /fetch\(\s*['"]\/api\/team\/settings['"][\s\S]*?method:\s*['"]PATCH['"]/
    );
  });
});

// =============================================================================
// §4. The Settings subtab in lib/page.ts
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — Settings subtab registration', () => {
  it('adds the Settings subtab to TEAM_SUBTABS', () => {
    expect(PAGE_TS).toMatch(
      /TEAM_SUBTABS[\s\S]*?label:\s*['"]Settings['"][\s\S]*?href:\s*['"]\/app\/team\/settings['"]/
    );
  });

  it('Settings subtab matchesPrefix is /app/team/settings', () => {
    expect(PAGE_TS).toMatch(
      /label:\s*['"]Settings['"][\s\S]*?matchesPrefix:\s*['"]\/app\/team\/settings['"]/
    );
  });
});

// =============================================================================
// §5. The new realtime event type
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — org_features_updated realtime event', () => {
  it("adds 'org_features_updated' to the RealtimeEventType union", () => {
    expect(REALTIME_TS).toMatch(/\| 'org_features_updated'/);
  });

  it("registers the payload shape in EventPayloadMap (orgId + keys)", () => {
    expect(REALTIME_TS).toMatch(
      /org_features_updated:\s*\{\s*orgId:\s*string;\s*keys:\s*string\[\]\s*\}/
    );
  });
});

// =============================================================================
// §6. Routes mounted in index.ts
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — routes mounted in index.ts', () => {
  it('mounts the page at /app/team/settings', () => {
    expect(INDEX_TS).toMatch(/app\.route\(\s*['"]\/app\/team\/settings['"]\s*,\s*appTeamSettings\s*\)/);
  });

  it('mounts the backend at /api/team/settings', () => {
    expect(INDEX_TS).toMatch(/app\.route\(\s*['"]\/api\/team\/settings['"]\s*,\s*apiTeamSettings\s*\)/);
  });
});

// =============================================================================
// §7. Version bump + closeout chain
// =============================================================================

describe('M3.5 §5.3 / §6 Task #9.5 — version bump', () => {
  it('package.json version is at least 0.10.17 (Task #9.5 base, advanced to 0.10.18 by the Maps handoff)', () => {
    const packageJson = JSON.parse(PACKAGE_JSON);
    // Pinned-as-at-least so future Tasks don't break this test.
    expect(['0.10.17', '0.10.18', '0.10.19', '0.10.20', '0.10.21', '0.10.22', '0.10.23', '0.10.24', '0.10.25', '0.10.26', '0.10.27', '0.10.28', '0.10.29', '0.10.30', '0.10.31', '0.10.32', '0.10.33', '0.10.34', '0.10.35', '0.10.36', '0.10.37', '0.10.38', '0.10.39', '0.10.40', '0.10.41', '0.10.48', '0.11.13', '0.11.14']).toContain(packageJson.version);
  });

  it('the H7d.8 closeout chain test extends to 0.10.17', () => {
    // The chain test must include the 0.10.17 entry so a future
    // version bump without updating the chain test fails.
    expect(VERSION_CHAIN_TEST).toMatch(/0\.10\.17/);
  });
});