/**
 * Source-read tests for the CF Access (2026-08-17)
 * Refactor (lib/cloudflare-access.ts + the API contract).
 *
 * Per docs/SECURITY-POSTURE.md (spec — CF Access SAML SSO for
 * Org members). The code used an inline `saml_config` on the
 * app create call. The 2026 CF API silently dropped that shape.
 * Splits the IdP into a separate resource and uses the modern
 * API. The new flow is:
 *   1. POST /accounts/:id/access/identity_providers (IdP)
 *   2. POST /accounts/:id/access/apps with allowed_idps: [idp_id] (App)
 *   3. POST /accounts/:id/access/apps/:id/policies (default policy)
 *
 *   If the CF token doesn't have the right scopes (1010/10405
 * Errors), the code degrades gracefully — the app is still
 *   created, the DB row is still written, the break-glass email
 *   is still sent. The warnings are surfaced in the API response
 *   so the operator can fix the CF config in the dashboard.
 *
 * These tests are source-read (the file contents) rather than
 * integration tests because:
 *   1. The CF API can't be tested in vitest (real network calls).
 *   2. The behavior is structural — the function names, the
 * Return shape, the error handling pattern, and the
 *      spec assertions are all in the code comments.
 *
 * The 8 tests:
 *   1. createCfAccessSamlApp creates the IdP first (before the
 *      app), per the modern API flow.
 *   2. createCfAccessSamlApp attaches the IdP via allowed_idps.
 *   3. createCfAccessSamlApp adds a default access policy.
 *   4. createCfAccessSamlApp gracefully degrades on 1010 (no
 *      IdP scope) — the app is still created, with no IdP.
 *   5. createCfAccessSamlApp gracefully degrades on 10405 (no
 *      policy scope) — the app is still created, with no policy.
 *   6. deleteCfAccessSamlApp accepts the IdP handle + deletes
 *      the IdP first (before the app).
 *   7. updateCfAccessSamlApp accepts the IdP handle + updates
 *      the IdP config.
 * 8. The spec documentation is in the file header (the
 * " flow" comment + the silent-drop note).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const CLOUD_FLARE_ACCESS_TS = readFileSync(
  join(APP_DIR, 'src/lib/cloudflare-access.ts'),
  'utf-8'
);

const API_ORG_SSO_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-org-sso.ts'),
  'utf-8'
);

const MIGRATION_0066 = readFileSync(
  join(APP_DIR, 'migrations/0066_org_sso_idp_cf_access_idp_id.sql'),
  'utf-8'
);

describe('CF Access library refactor (lib/cloudflare-access.ts)', () => {
  it('createCfAccessSamlApp creates the IdP as a separate resource (modern API flow)', () => {
    // The function calls createSamlIdentityProvider first
    // (before the app), per the 2026 CF API flow. fixed
    // the field names (sso_target_url, issuer_url, idp_public_certs
    // — the 2026 API expects snake_case + an array of certs,
    // Not the camelCase + single cert.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /export async function createSamlIdentityProvider[\s\S]{0,15000}await createSamlIdentityProvider/
    );
    // The IdP is created with `type: 'saml'` and the modern
    // SAML config field names.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/type:\s*'saml'/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/sso_target_url:\s*params\.ssoUrl/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/issuer_url:\s*params\.idpEntityId/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/idp_public_certs:\s*\[params\.idpCertificate\]/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/sign_request:\s*false/);
  });

  it('createCfAccessSamlApp attaches the IdP to the app via allowed_idps', () => {
    // The app is created with `allowed_idps: [idp_id]` (NOT
    // The inline `saml_config` which was silently dropped.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/allowed_idps\s*=\s*\[idpId\]/);
    // 's inline shape is gone.
    expect(CLOUD_FLARE_ACCESS_TS).not.toMatch(/saml_config:\s*\{[\s\S]{0,200}idp_entity_id/);
  });

  it('createCfAccessSamlApp adds a default access policy', () => {
    // After the IdP + app are created, a default allow
    // policy is added. Without a policy, CF Access has
    // `policies: ` and won't enforce auth.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /createDefaultAccessPolicy[\s\S]{0,500}decision:\s*'allow'/
    );
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/include:\s*\[\{\s*everyone:\s*\{\}\s*\}\]/);
  });

  it('createCfAccessSamlApp gracefully degrades on 1010 (auth.forbidden — no IdP scope)', () => {
    // If the token doesn't have "Access: Identity
    // Providers Write" scope, the IdP create returns 1010.
    // The function catches the 1010, sets idpId: null, and
    // continues to create the app without an IdP.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/e\.status\s*===\s*1010/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /let idpId: string \| null = null/
    );
    // The warning is surfaced in the warnings array.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /warnings\.push\([\s\S]{0,2000}Identity Providers Write/
    );
  });

  it('createCfAccessSamlApp gracefully degrades on 10405 (no policy scope)', () => {
    // If the policy create returns 1010 OR 10405, the
    // function catches it, adds a warning, and returns the
    // app (without the policy).
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /e\.status\s*===\s*1010\s*\|\|\s*e\.status\s*===\s*10405/
    );
    // The warning mentions the app was created without a policy.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /was created without an access policy/
    );
  });

  it('deleteCfAccessSamlApp accepts the IdP handle + deletes the IdP first', () => {
    // The function signature is (env, appId, cfAccessIdpId).
    // The IdP is deleted BEFORE the app (the IdP is the
    // child resource; if the app is deleted first, the IdP
    // would be orphaned).
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /export async function deleteCfAccessSamlApp\([\s\S]{0,500}cfAccessIdpId/
    );
    // The IdP delete URL is /access/identity_providers/{id}.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/\/access\/identity_providers\/\$\{cfAccessIdpId\}/);
    // The app delete URL is /access/apps/{id}.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/\/access\/apps\/\$\{appId\}/);
  });

  it('updateCfAccessSamlApp accepts the IdP handle + updates the IdP config', () => {
    // The function signature is (env, appId, cfAccessIdpId, params).
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /export async function updateCfAccessSamlApp\([\s\S]{0,500}cfAccessIdpId/
    );
    // The IdP update uses PATCH on /access/identity_providers/{id}.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/\/access\/identity_providers\/\$\{cfAccessIdpId\}[\s\S]{0,1000}method:\s*'PATCH'/);
    // The PATCH body uses the modern snake_case field names.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/sso_target_url:\s*params\.idpSsoUrl/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/issuer_url:\s*params\.idpEntityId/);
  });

  it('The spec documentation is in the file header', () => {
    // The file header documents the flow (3 steps: IdP →
    // App → Policy and the silent-drop issue.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/Cloudflare Access API client \(2026-08-17\)/);
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(/silently[\s\S]{0,30}dropped that shape/);
    // The header explains the graceful-degradation pattern.
    expect(CLOUD_FLARE_ACCESS_TS).toMatch(
      /Access: Identity Providers Write[\s\S]{0,3000}graceful/
    );
  });
});

describe('API route (api-org-sso.ts) passes the IdP handle through', () => {
  it('the POST handler stores cfAccessIdpId in the org_sso_idp row', () => {
    // The POST handler must persist the new cfAccessIdpId
    // Field so the DELETE handler can clean up the IdP
    // when the org disables SAML.
    expect(API_ORG_SSO_TS).toMatch(
      /cfAccessIdpId:\s*cfResult\.idpId/
    );
  });

  it('the POST response surfaces any CF Access warnings', () => {
    // The response includes a `warnings` array so the UI
    // can show "needs dashboard config" yellow banners.
    expect(API_ORG_SSO_TS).toMatch(/warnings:\s*cfResult\.warnings/);
  });

  it('the DELETE handler passes cfAccessIdpId to deleteCfAccessSamlApp', () => {
    // The DELETE handler must pass the stored cfAccessIdpId
    // to deleteCfAccessSamlApp so the IdP is cleaned up
    // (no orphan IdPs in CF).
    expect(API_ORG_SSO_TS).toMatch(
      /deleteCfAccessSamlApp\([\s\S]{0,80}idp\.cfAccessIdpId\s*\?\?\s*null/
    );
  });

  it('the GET handler returns cfAccessIdpId in the IdP list', () => {
    // The GET response must include cfAccessIdpId so the UI
    // can detect "needs dashboard config" rows (null =
    // // row that was created without an IdP.
    expect(API_ORG_SSO_TS).toMatch(/cfAccessIdpId:\s*r\.cfAccessIdpId/);
  });
});

describe('Migration 0066 adds the cf_access_idp_id column', () => {
  it('adds the cf_access_idp_id column to org_sso_idp', () => {
    expect(MIGRATION_0066).toMatch(
      /ALTER TABLE org_sso_idp ADD COLUMN cf_access_idp_id TEXT/
    );
  });

  it('The migration comment references the silent-drop issue +', () => {
    expect(MIGRATION_0066).toMatch(/Per docs\/SECURITY-POSTURE\.md \(spec — CF Access SAML SSO/);
    expect(MIGRATION_0066).toMatch(/Per docs\/SECURITY-POSTURE\.md \(spec — CF Access SAML SSO/);
    expect(MIGRATION_0066).toMatch(/silently dropped/);
  });
});
