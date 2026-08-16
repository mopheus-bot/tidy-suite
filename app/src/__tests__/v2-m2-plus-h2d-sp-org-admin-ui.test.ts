/**
 * Tests for v2 M2+ H2d (2026-08-16) — Service Provider org-admin UI.
 *
 * H2d is the operator-facing surface that calls the H2c
 * org admin API. The slice ships:
 *   - GET /app/team/service-providers (list page with status + role filters)
 *   - GET /app/team/service-providers/invite (invite form)
 *   - GET /app/team/service-providers/:id (detail page: profile + assignments + audit log + deactivate button)
 *   - POST /app/team/service-providers/:id/deactivate (deactivate action)
 *   - The Members / Crews / Service providers sub-nav at the top of every /app/team/* sub-page
 *   - The 4 brand CSS classes (.sp-list-page, .invite-form, .sp-detail-popup, .scope-badge) + the .team-subnav class
 *
 * Test scope (~12 tests, target 1443 -> 1455):
 *   - 1 source-read on app-team-service-providers.ts (the 4 routes)
 *   - 1 source-read on the team sub-nav helper
 *   - 1 source-read on the index.ts mount
 *   - 1 source-read on page.ts (the 4 brand CSS classes + .team-subnav)
 *   - 1 source-read on the app-team-roster.ts sub-nav addition
 *   - 1 source-read on the app-team-crews.ts sub-nav addition
 *   - 1 source-read on the deactivate action (form submit, no fetch)
 *   - 1 source-read on the audit log write in the deactivate handler
 *   - 1 source-read on the filter pill rendering
 *   - 1 source-read on the role gates (read vs manage)
 *   - 1 source-read on the cross-org isolation (the customerId filter)
 *   - 1 source-read on the scope badge class set
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SP_UI_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-service-providers.ts'),
  'utf-8'
);
const ROSTER_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-roster.ts'),
  'utf-8'
);
const CREWS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-team-crews.ts'),
  'utf-8'
);
const INDEX_TS = readFileSync(
  join(APP_DIR, 'src/index.ts'),
  'utf-8'
);
const PAGE_TS = readFileSync(
  join(APP_DIR, 'src/lib/page.ts'),
  'utf-8'
);

describe('v2 M2+ H2d — Service Provider org-admin UI (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. app-team-service-providers.ts — the 4 routes
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the 4 routes', () => {
    it('exports the 4 expected routes (list, invite, detail, deactivate)', () => {
      // The list page.
      expect(SP_UI_TS).toMatch(
        /app\.get\('\/',\s*async\s*\(c\)\s*=>\s*\{[\s\S]*?sp-list-page/
      );
      // The invite form.
      expect(SP_UI_TS).toMatch(
        /app\.get\('\/invite',\s*async\s*\(c\)/
      );
      // The detail page.
      expect(SP_UI_TS).toMatch(
        /app\.get\('\/:id',\s*async\s*\(c\)/
      );
      // The deactivate action.
      expect(SP_UI_TS).toMatch(
        /app\.post\('\/:id\/deactivate',\s*async\s*\(c\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §2. Team sub-nav helper
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the team sub-nav helper', () => {
    it('exports a renderTeamSubnav helper that renders the 3 team sub-pages', () => {
      // The helper exists.
      expect(SP_UI_TS).toMatch(
        /function renderTeamSubnav\(activeHref: string\): string/
      );
      // The 3 sub-nav items.
      expect(SP_UI_TS).toMatch(/Members/);
      expect(SP_UI_TS).toMatch(/Crews/);
      expect(SP_UI_TS).toMatch(/Service providers/);
    });
  });

  // ------------------------------------------------------------------
  // §3. src/index.ts — the route mount
  // ------------------------------------------------------------------
  describe('src/index.ts — mounts the new routes at /app/team/service-providers', () => {
    it('imports appTeamServiceProviders and mounts the route at /app/team/service-providers', () => {
      // The import.
      expect(INDEX_TS).toMatch(
        /import appTeamServiceProviders from ['"]\.\/routes\/app-team-service-providers['"]/
      );
      // The mount.
      expect(INDEX_TS).toMatch(
        /app\.route\('\/app\/team\/service-providers',\s*appTeamServiceProviders\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §4. src/lib/page.ts — the 4 brand CSS classes + .team-subnav
  // ------------------------------------------------------------------
  describe('src/lib/page.ts — the brand CSS classes', () => {
    it('exports the 4 SP brand CSS classes + the team sub-nav', () => {
      // .sp-list-page — the list page wrapper.
      expect(PAGE_TS).toMatch(/\.sp-list-page\s*\{/);
      // .invite-form — the invite form layout.
      expect(PAGE_TS).toMatch(/\.invite-form\s*\{/);
      // .sp-detail-popup — the detail page wrapper.
      expect(PAGE_TS).toMatch(/\.sp-detail-popup\s*\{/);
      // .scope-badge — the per-SP scope pill.
      expect(PAGE_TS).toMatch(/\.scope-badge\s*\{/);
      // The 3 scope variants (read-only / scheduling / full).
      expect(PAGE_TS).toMatch(/\.scope-read_only\s*\{/);
      expect(PAGE_TS).toMatch(/\.scope-scheduling_only\s*\{/);
      expect(PAGE_TS).toMatch(/\.scope-full\s*\{/);
      // The team sub-nav (shared with the roster + crews pages).
      expect(PAGE_TS).toMatch(/\.team-subnav\s*\{/);
      expect(PAGE_TS).toMatch(/\.team-subnav-item\s*\{/);
      expect(PAGE_TS).toMatch(/\.team-subnav-item\.active\s*\{/);
    });
  });

  // ------------------------------------------------------------------
  // §5. The team sub-nav addition to the roster page
  // ------------------------------------------------------------------
  describe('app-team-roster.ts — the sub-nav addition', () => {
    it('renders the team sub-nav at the top of the page (Members active)', () => {
      // The sub-nav is rendered with the 3 items.
      expect(ROSTER_TS).toMatch(/team-subnav/);
      expect(ROSTER_TS).toMatch(/Members/);
      expect(ROSTER_TS).toMatch(/Crews/);
      expect(ROSTER_TS).toMatch(/Service providers/);
      // The "Members" link is the active one (this is the roster page).
      expect(ROSTER_TS).toMatch(
        /class="team-subnav-item active" href="\/app\/team\/roster"/
      );
    });
  });

  // ------------------------------------------------------------------
  // §6. The team sub-nav addition to the crews page
  // ------------------------------------------------------------------
  describe('app-team-crews.ts — the sub-nav addition', () => {
    it('renders the team sub-nav at the top of the page (Crews active)', () => {
      expect(CREWS_TS).toMatch(/team-subnav/);
      // The "Crews" link is the active one.
      expect(CREWS_TS).toMatch(
        /class="team-subnav-item active" href="\/app\/team\/crews"/
      );
    });
  });

  // ------------------------------------------------------------------
  // §7. The deactivate action — form submit, no fetch
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the deactivate action', () => {
    it('is a form submit (method=post, not a fetch) to avoid the bfcache stale-state bug', () => {
      // The route is a POST handler (matches the customer portal's
      // logout pattern — no fetch, the bfcache is busted via
      // the ?b=<ts> query param on the redirect).
      expect(SP_UI_TS).toMatch(
        /app\.post\('\/:id\/deactivate',\s*async\s*\(c\)/
      );
      // The redirect includes the bfcache-bust query param.
      expect(SP_UI_TS).toMatch(
        /c\.redirect\(`\/app\/team\/service-providers\/\$\{spId\}\?b=\$\{Date\.now\(\)\}`\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §8. The audit log write in the deactivate handler
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the audit log write', () => {
    it('writes a "deactivated" row to the SP audit log on deactivate', () => {
      // The insert is to serviceProviderAuditLog.
      expect(SP_UI_TS).toMatch(
        /db\.insert\(schema\.serviceProviderAuditLog\)/
      );
      // The action is 'deactivated'.
      expect(SP_UI_TS).toMatch(
        /serviceProviderAuditLog[\s\S]*?action:\s*'deactivated'/
      );
      // The metadata captures the actor (org admin) + the method.
      expect(SP_UI_TS).toMatch(
        /metadata: JSON\.stringify\(\{[\s\S]*?method: 'org_admin_form'/
      );
    });
  });

  // ------------------------------------------------------------------
  // §9. The filter pill rendering
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the filter pills', () => {
    it('renders 2 filter pill rows (status + role) with the active filter highlighted', () => {
      // The status pills (All + 3 statuses).
      expect(SP_UI_TS).toMatch(/VALID_STATUS\.map/);
      // The role pills (4 roles).
      expect(SP_UI_TS).toMatch(/VALID_ROLE\.map/);
      // The active-pill class.
      expect(SP_UI_TS).toMatch(/sp-filter-pill-active/);
    });
  });

  // ------------------------------------------------------------------
  // §10. The role gates — read vs manage
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the role gates', () => {
    it('gates the list + detail on service_providers.read (any member)', () => {
      // The list page allows owner/admin/manager/member/viewer.
      expect(SP_UI_TS).toMatch(
        /const ALLOWED: Role\[\] = \['owner',\s*'admin',\s*'manager',\s*'member',\s*'viewer'\];/
      );
      // The same ALLOWED list gates the detail page.
      const listMatch = SP_UI_TS.match(/ALLOWED: Role\[\]/g) || [];
      expect(listMatch.length).toBeGreaterThanOrEqual(2);
    });

    it('gates the invite + deactivate on service_providers.manage (owner/admin only)', () => {
      // The invite page checks for owner/admin explicitly.
      expect(SP_UI_TS).toMatch(
        /if \(org\.role !== 'owner' && org\.role !== 'admin'\) \{[\s\S]*?Service providers — access denied/
      );
      // The deactivate handler checks for owner/admin.
      const match = SP_UI_TS.match(
        /if \(org\.role !== 'owner' && org\.role !== 'admin'\) \{[\s\S]*?return c\.text\('Forbidden'/
      );
      expect(match).toBeTruthy();
    });
  });

  // ------------------------------------------------------------------
  // §11. The cross-org isolation (the customerId filter)
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the cross-org isolation', () => {
    it('scopes the SP detail lookup to the org (the customerId filter is the auth boundary)', () => {
      // The detail page's SP lookup includes the orgId filter.
      expect(SP_UI_TS).toMatch(
        /app\.get\('\/:id'[\s\S]*?eq\(schema\.serviceProviders\.id,\s*spId\)[\s\S]*?eq\(schema\.serviceProviders\.orgId,\s*org\.id\)/
      );
      // The deactivate handler's SP lookup includes the orgId filter.
      expect(SP_UI_TS).toMatch(
        /app\.post\('\/:id\/deactivate'[\s\S]*?eq\(schema\.serviceProviders\.id,\s*spId\)[\s\S]*?eq\(schema\.serviceProviders\.orgId,\s*org\.id\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §12. The scope badge class set
  // ------------------------------------------------------------------
  describe('app-team-service-providers.ts — the scope badge', () => {
    it('uses the 3 scope variants (read-only / scheduling / full) on the assignment rows', () => {
      // The SCOPE_LABEL map has all 3 scopes.
      expect(SP_UI_TS).toMatch(/read_only: 'Read-only'/);
      expect(SP_UI_TS).toMatch(/scheduling_only: 'Scheduling'/);
      expect(SP_UI_TS).toMatch(/full: 'Full'/);
      // The assignment row uses the scope badge.
      expect(SP_UI_TS).toMatch(
        /sp-assignment-row[\s\S]*?scope-badge scope-\$\{escape\(a\.scope\)\}/
      );
    });
  });
});
