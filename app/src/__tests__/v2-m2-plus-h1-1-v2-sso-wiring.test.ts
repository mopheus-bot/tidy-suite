/**
 * v2 M2+ H1.1 v2 (2026-08-17) — H1.1 v2 wiring + UI source-read tests.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org
 * members): v1 shipped the schema + parser + API + middleware
 * skeleton. v2 wires the middleware into the request flow, builds
 * the org-admin UI, and adds the break-glass password generator.
 *
 * This file is a comprehensive source-read + unit-test pass that
 * verifies the v2 work landed correctly. The test categories:
 *
 *   1. Auth-middleware wiring — `requireAuth` short-circuits on
 *      `c.get('cfAccessUser')` before falling through to
 *      better-auth. The `AppContext` type now declares
 *      `cfAccessUser` + `cfAccessOrgId` variables.
 *
 *   2. Global middleware wiring — `cfAccessMiddleware` is
 *      imported into `src/index.ts` and applied via
 *      `app.use('*', cfAccessMiddleware)`.
 *
 *   3. The break-glass module — `src/lib/sso-break-glass.ts`
 *      exists and exports the 4 key functions. The break-glass
 *      INSERT has the at-allow-raw escape hatch with the
 *      required code comment.
 *
 *   4. The SSO API + page — the api-org-sso route calls
 *      `generateBreakGlassForOrgMembers` + `sendBreakGlassEmail`
 *      on the POST handler success path. The page handler
 *      exists at /app/org-settings/sso.
 *
 *   5. The org-subnav + SSO page styles — the CSS classes
 *      `.org-subnav` (and item variants) + `.sso-card` +
 *      `.sso-status-pill` exist in `src/lib/page.ts`.
 *
 *   6. Migration 0060 sanity — the `org_sso_config` table
 *      migration is in place (regression check from v1).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const AUTH_MIDDLEWARE_TS = readFileSync(
  join(APP_DIR, 'src/lib/auth-middleware.ts'),
  'utf-8'
);
// Note: src/middleware/cf-access.ts has its own dedicated
// test file (src/middleware/__tests__/cf-access.test.ts,
// 12 tests) that exercises the cookie decoder + lookup
// function + isCfAccessAuthenticated helper. This file
// focuses on the v2 wiring (AppContext, requireAuth
// short-circuit, global middleware mount).
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const SSO_BREAK_GLASS_TS = readFileSync(
  join(APP_DIR, 'src/lib/sso-break-glass.ts'),
  'utf-8'
);
const API_ORG_SSO_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-org-sso.ts'),
  'utf-8'
);
const APP_ORG_SETTINGS_TS = readFileSync(
  join(APP_DIR, 'src/routes/app-org-settings.ts'),
  'utf-8'
);
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const MIGRATION_0060 = readFileSync(
  join(APP_DIR, 'migrations/0060_org_sso_config.sql'),
  'utf-8'
);

// ============================================================================
// §1. Auth-middleware wiring
// ============================================================================

describe('H1.1 v2 — auth-middleware wiring', () => {
  it('AppContext declares cfAccessUser + cfAccessOrgId variables', () => {
    expect(AUTH_MIDDLEWARE_TS).toMatch(/cfAccessUser\?: SessionUser/);
    expect(AUTH_MIDDLEWARE_TS).toMatch(/cfAccessOrgId\?: string/);
  });

  it('requireAuth short-circuits on c.get("cfAccessUser") before better-auth', () => {
    // The v2 wiring reads c.get('cfAccessUser') BEFORE
    // calling createAuth + getSession. The order matters —
    // if the SAML user is set, we never hit better-auth.
    const cfAccessBlock = extractFunction(
      AUTH_MIDDLEWARE_TS,
      'export const requireAuth: MiddlewareHandler<AppContext>',
      /^\};\s*$/m
    );
    expect(cfAccessBlock).toMatch(/c\.get\(['"]cfAccessUser['"]\)/);
    expect(cfAccessBlock).toMatch(/c\.get\(['"]cfAccessOrgId['"]\)/);
    // The SAML block must appear BEFORE the better-auth
    // `const ba = createAuth` line.
    const cfAccessIdx = cfAccessBlock.indexOf('cfAccessUser');
    const baIdx = cfAccessBlock.indexOf('const ba = createAuth');
    expect(cfAccessIdx).toBeGreaterThan(0);
    expect(baIdx).toBeGreaterThan(0);
    expect(cfAccessIdx).toBeLessThan(baIdx);
  });

  it('requireAuth pins tidy_active_org cookie to the SAML org', () => {
    const cfAccessBlock = extractFunction(
      AUTH_MIDDLEWARE_TS,
      'export const requireAuth: MiddlewareHandler<AppContext>',
      /^\};\s*$/m
    );
    expect(cfAccessBlock).toMatch(/setCookie\(c, ACTIVE_ORG_COOKIE, cfAccessOrgId/);
  });

  it('requireAuth returns 403 when SAML cookie says user is in org but DB disagrees (stale membership)', () => {
    const cfAccessBlock = extractFunction(
      AUTH_MIDDLEWARE_TS,
      'export const requireAuth: MiddlewareHandler<AppContext>',
      /^\};\s*$/m
    );
    expect(cfAccessBlock).toMatch(/saml_stale_membership/);
    expect(cfAccessBlock).toMatch(/403/);
  });
});

// ============================================================================
// §2. Global middleware wiring
// ============================================================================

describe('H1.1 v2 — global middleware wiring in index.ts', () => {
  it('imports cfAccessMiddleware from src/middleware/cf-access', () => {
    expect(INDEX_TS).toMatch(
      /import\s*\{[^}]*cfAccessMiddleware[^}]*\}\s*from\s*['"]\.\/middleware\/cf-access['"]/
    );
  });

  it('applies cfAccessMiddleware globally with app.use("*", ...)', () => {
    // Find the app.use('*', cfAccessMiddleware) line. We
    // allow optional whitespace + the middleware to appear
    // anywhere in the file (it must come before the route
    // mounts to be effective).
    expect(INDEX_TS).toMatch(/app\.use\(\s*['"]\*['"]\s*,\s*cfAccessMiddleware\s*\)/);
  });
});

// ============================================================================
// §3. The break-glass module
// ============================================================================

describe('H1.1 v2 — break-glass module (src/lib/sso-break-glass.ts)', () => {
  it('exports the 4 key functions', () => {
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /export\s+(?:async\s+)?function\s+generateBreakGlassPassword/
    );
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /export\s+(?:async\s+)?function\s+hashBreakGlassPassword/
    );
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /export\s+(?:async\s+)?function\s+setBreakGlassPassword/
    );
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /export\s+(?:async\s+)?function\s+generateBreakGlassForOrgMembers/
    );
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /export\s+(?:async\s+)?function\s+sendBreakGlassEmail/
    );
  });

  it('uses scrypt for password hashing (better-auth compatible)', () => {
    // The hash format must be `<salt-hex>:<derived-hex>`.
    expect(SSO_BREAK_GLASS_TS).toMatch(/scryptSync/);
    // The hash output joins salt + derived with a colon.
    expect(SSO_BREAK_GLASS_TS).toMatch(/salt\.toString\(['"]hex['"]\)/);
    expect(SSO_BREAK_GLASS_TS).toMatch(/derived\.toString\(['"]hex['"]\)/);
  });

  it('uses 24-char password from URL-safe alphabet', () => {
    expect(SSO_BREAK_GLASS_TS).toMatch(/BREAK_GLASS_PASSWORD_LENGTH\s*=\s*24/);
    expect(SSO_BREAK_GLASS_TS).toMatch(
      /['"]abcdefghijklmnopqrstuvwxyz['"]\s*\+\s*['"]ABCDEFGHIJKLMNOPQRSTUVWXYZ['"]/
    );
  });

  it('the break-glass INSERT has /* @allow-raw */ with a code comment', () => {
    // The CI guard requires the escape hatch on the same
    // line as (or within 1 line of) the .insert() call.
    // We assert the comment + the insert are both present
    // in the file and reasonably close.
    const insertIdx = SSO_BREAK_GLASS_TS.indexOf('db.insert(schema.account)');
    expect(insertIdx).toBeGreaterThan(0);
    // Look back 600 chars for the escape hatch.
    const before = SSO_BREAK_GLASS_TS.slice(Math.max(0, insertIdx - 600), insertIdx);
    expect(before).toMatch(/\/\*\s*@allow-raw\s*\*\//);
    // And the code comment explaining why.
    expect(before).toMatch(/USER-scoped|userId, not orgId/);
  });
});

// ============================================================================
// §4. SSO API + page
// ============================================================================

describe('H1.1 v2 — SSO API calls break-glass on POST success', () => {
  it('imports the break-glass helpers', () => {
    expect(API_ORG_SSO_TS).toMatch(
      /import\s*\{[^}]*generateBreakGlassForOrgMembers[^}]*\}\s*from\s*['"]\.\.\/lib\/sso-break-glass['"]/
    );
    expect(API_ORG_SSO_TS).toMatch(
      /import\s*\{[^}]*sendBreakGlassEmail[^}]*\}\s*from\s*['"]\.\.\/lib\/sso-break-glass['"]/
    );
  });

  it('the POST handler calls break-glass generation + email send on success', () => {
    // Extract the POST handler body and verify it calls
    // both helpers before returning success.
    const postBlock = extractFunction(
      API_ORG_SSO_TS,
      "sso.post('/:id/sso'",
      /^\}\);/m
    );
    expect(postBlock).toMatch(/await generateBreakGlassForOrgMembers\(c\.env, orgId\)/);
    expect(postBlock).toMatch(/await sendBreakGlassEmail\(c\.env,/);
    // The response includes a breakGlass summary.
    expect(postBlock).toMatch(/breakGlass:\s*breakGlassSummary/);
  });
});

describe('H1.1 v2 — SSO UI page at /app/org-settings/sso', () => {
  it('mounts the /sso route on the appOrgSettings router', () => {
    expect(APP_ORG_SETTINGS_TS).toMatch(/appOrgSettings\.get\(\s*['"]\/sso['"]/);
  });

  it('owner-only (returns 403 for non-owners)', () => {
    const ssoBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      "appOrgSettings.get('/sso'",
      /^\}\);/m
    );
    expect(ssoBlock).toMatch(/role !== ['"]owner['"]/);
    expect(ssoBlock).toMatch(/403/);
  });

  it('loads the org_sso_config row + delegates rendering to renderSsoBody', () => {
    // v3 (multi-IdP): the handler reads BOTH org_sso_config
    // (the sso_enabled flag) AND org_sso_idp (the IdP list).
    // renderSsoBody now takes (orgId, orgName, ssoEnabled,
    // idps) instead of (orgId, orgName, sso).
    const ssoBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      "appOrgSettings.get('/sso'",
      /^\}\);/m
    );
    expect(ssoBlock).toMatch(/schema\.orgSsoConfig/);
    expect(ssoBlock).toMatch(/schema\.orgSsoIdp/);
    expect(ssoBlock).toMatch(/renderSsoBody\(/);

    // The renderSsoBody function uses the ssoEnabled arg +
    // the idps list to render the status pill + IdP cards.
    const renderBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      'function renderSsoBody(',
      /^}\s*$/m
    );
    expect(renderBlock).toMatch(/ssoEnabled/);
    expect(renderBlock).toMatch(/idps\.length/);
    expect(renderBlock).toMatch(/idpPriority/);
  });

  it('the form posts to /api/orgs/:id/sso and handles the response', () => {
    // The page includes a client-side script that POSTs to
    // the API on form submit. We just verify the URL +
    // method are wired.
    const renderBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      'function renderSsoBody(',
      /^}\s*$/m
    );
    expect(renderBlock).toMatch(
      /fetch\(['"]\/api\/orgs\/['"]\s*\+\s*encodeURIComponent\(orgId\)/
    );
    expect(renderBlock).toMatch(/method:\s*['"]POST['"]/);
    expect(renderBlock).toMatch(/method:\s*['"]DELETE['"]/);
  });

  it('includes copy-to-clipboard + download-as-xml for the SP metadata', () => {
    const renderBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      'function renderSsoBody(',
      /^}\s*$/m
    );
    expect(renderBlock).toMatch(/navigator\.clipboard\.writeText/);
    expect(renderBlock).toMatch(/URL\.createObjectURL/);
    expect(renderBlock).toMatch(/tidy-sp-metadata\.xml/);
  });
});

describe('H1.1 v2 — General tab keeps the org-subnav', () => {
  it('the /app/org-settings page renders the org-subnav with General + SSO tabs', () => {
    const renderBlock = extractFunction(
      APP_ORG_SETTINGS_TS,
      'function renderOrgSettingsBody(',
      /^}\s*$/m
    );
    expect(renderBlock).toMatch(/<nav\s+class="org-subnav"/);
    expect(renderBlock).toMatch(/href="\/app\/org-settings">General</);
    expect(renderBlock).toMatch(/href="\/app\/org-settings\/sso">Single sign-on</);
  });
});

// ============================================================================
// §5. The org-subnav + SSO page styles
// ============================================================================

describe('H1.1 v2 — CSS classes in src/lib/page.ts', () => {
  it('defines .org-subnav + .org-subnav-item + .org-subnav-item.active', () => {
    expect(PAGE_TS).toMatch(/\.org-subnav\s*\{/);
    expect(PAGE_TS).toMatch(/\.org-subnav-item\s*\{/);
    expect(PAGE_TS).toMatch(/\.org-subnav-item\.active\s*\{/);
  });

  it('defines .sso-card + .sso-status-pill (.is-on / .is-off)', () => {
    expect(PAGE_TS).toMatch(/\.sso-card\s*\{/);
    expect(PAGE_TS).toMatch(/\.sso-status-pill\s*\{/);
    expect(PAGE_TS).toMatch(/\.sso-status-pill\.is-on\s*\{/);
    expect(PAGE_TS).toMatch(/\.sso-status-pill\.is-off\s*\{/);
  });

  it('defines .sso-form-row + .sso-actions + .sso-sp-metadata', () => {
    expect(PAGE_TS).toMatch(/\.sso-form-row\s*\{/);
    expect(PAGE_TS).toMatch(/\.sso-actions\s*\{/);
    expect(PAGE_TS).toMatch(/\.sso-sp-metadata\s*\{/);
  });

  it('defines .sso-break-glass-note', () => {
    expect(PAGE_TS).toMatch(/\.sso-break-glass-note\s*\{/);
  });
});

// ============================================================================
// §6. Migration 0060 sanity (regression check from v1)
// ============================================================================

describe('H1.1 v2 — migration 0060 regression check', () => {
  it('migration 0060 still creates the org_sso_config table with the same schema', () => {
    expect(MIGRATION_0060).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? org_sso_config/);
    expect(MIGRATION_0060).toMatch(/org_id\s+TEXT\s+PRIMARY KEY/);
    expect(MIGRATION_0060).toMatch(/sso_enabled\s+INTEGER\s+NOT NULL\s+DEFAULT 0/);
    expect(MIGRATION_0060).toMatch(/cf_access_app_id\s+TEXT/);
    expect(MIGRATION_0060).toMatch(/cf_access_aud\s+TEXT/);
    expect(MIGRATION_0060).toMatch(/idp_entity_id\s+TEXT/);
    expect(MIGRATION_0060).toMatch(/idp_sso_url\s+TEXT/);
    expect(MIGRATION_0060).toMatch(/idp_certificate\s+TEXT/);
  });
});

// ============================================================================
// Helpers
// ============================================================================

/**
 * Extract a top-level function body (from `start` marker to
 * the first line that matches `end`). Returns the body as a
 * string. Used by source-read tests to scope assertions to
 * a specific function without false positives from the rest
 * of the file.
 */
function extractFunction(source: string, start: string, end: RegExp): string {
  const startIdx = source.indexOf(start);
  if (startIdx === -1) {
    throw new Error(`Could not find start marker: ${start}`);
  }
  const rest = source.slice(startIdx);
  const endMatch = rest.match(end);
  if (!endMatch || endMatch.index === undefined) {
    throw new Error(`Could not find end marker: ${end}`);
  }
  return rest.slice(0, endMatch.index + endMatch[0].length);
}
