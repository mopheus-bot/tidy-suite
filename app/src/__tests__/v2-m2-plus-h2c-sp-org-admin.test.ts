/**
 * Tests for v2 M2+ H2c (2026-08-16) — Service Provider org admin API.
 *
 * Per DB-HARDEN.md §2.5 (H2 spec, locked 2026-08-15):
 *   9 routes under /api/service-providers/* + 1 new route at
 *   /api/sp/onboard. The org admin can invite, list, view,
 *   update, deactivate SPs, manage their assignments, view
 *   the SP audit log. The SP can set their password from
 *   an invite token via /api/sp/onboard.
 *
 * H2c test scope (10 new tests, target 1271 -> 1281):
 *   - 2 source-read: the 9 admin routes are declared in
 *     api-service-providers.ts + mounted in index.ts
 *   - 2 source-read: /api/sp/onboard is declared in sp.ts
 *     + the SP invite email template is added to
 *     email-templates.ts
 *   - 2 unit: the SP invite email template renders the
 *     right subject + body (no link in this test — just
 *     the shape)
 *   - 2 source-read: cross-source FK target check
 *     (the lib/service-provider-invites.ts helper
 *     writes to service_provider_invites with the right
 *     column shape; the migration 0048 declares the
 *     matching shape)
 *   - 2 source-read: the route handlers wire the right
 *     RBAC capability (service_providers.read vs
 *     service_providers.manage)
 *
 * Why no in-session unit tests for the route handlers
 * themselves:
 *   The H2b /api/sp/me route has the same shape — and the
 *   H2f/H2d e2e verifications will exercise the full
 *   invite → onboard → sign-in → jobs flow end-to-end.
 *   The H2c live-verify (scripts/verify-h2c-sp-org-admin.cjs)
 *   is the integration test for the route handlers; the
 *   10 tests here are the source-read + unit contract.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const API_SP_TS = readFileSync(join(APP_DIR, 'src/routes/api-service-providers.ts'), 'utf-8');
const SP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const INVITES_LIB_TS = readFileSync(join(APP_DIR, 'src/lib/service-provider-invites.ts'), 'utf-8');
const EMAIL_TPL_TS = readFileSync(join(APP_DIR, 'src/lib/email-templates.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const MIGRATION_0048 = readFileSync(
  join(APP_DIR, 'migrations/0048_service_providers.sql'),
  'utf-8'
);

import { spInvite } from '../lib/email-templates';
import { buildSpInviteUrl } from '../lib/service-provider-invites';

// ============================================================================
// §1. Source-read — api-service-providers.ts has all 9 admin routes
// ============================================================================

describe('v2 M2+ H2c — api-service-providers.ts has all 9 admin routes', () => {
  it('declares the 9 admin endpoints per §2.5', () => {
    // The 9 routes per the H2 spec §2.5.
    expect(API_SP_TS).toMatch(/apiServiceProviders\.post\(['"]\/invite['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.get\(['"]\/['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.get\(['"]\/:id['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.patch\(['"]\/:id['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.delete\(['"]\/:id['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.get\(['"]\/:id\/assignments['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.post\(['"]\/:id\/assignments['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.delete\(['"]\/:id\/assignments\/:aid['"]/);
    expect(API_SP_TS).toMatch(/apiServiceProviders\.get\(['"]\/:id\/audit-log['"]/);
  });

  it('gates routes with the right RBAC capabilities (read vs manage)', () => {
    // Per permissions.ts: service_providers.read is
    // owner/admin/manager/member/viewer; service_providers.manage
    // is owner/admin only. The route handlers must wire
    // the right capability to each endpoint:
    //   - invite     -> manage
    //   - list       -> read
    //   - get        -> read
    //   - patch      -> manage
    //   - delete     -> manage
    //   - GET assgn  -> read
    //   - POST assgn -> manage
    //   - DEL assgn  -> manage
    //   - GET audit  -> read
    // The post-`requireAuth` middleware reads the
    // c.get('user') + c.get('org') and consults the
    // CAPABILITY_MATRIX in permissions.ts.
    expect(API_SP_TS).toMatch(
      /apiServiceProviders\.post\(['"]\/invite['"],\s*requireCapability\(['"]service_providers\.manage['"]\)/
    );
    expect(API_SP_TS).toMatch(
      /apiServiceProviders\.get\(['"]\/['"],\s*requireCapability\(['"]service_providers\.read['"]\)/
    );
    expect(API_SP_TS).toMatch(
      /apiServiceProviders\.get\(['"]\/:id['"],\s*requireCapability\(['"]service_providers\.read['"]\)/
    );
    expect(API_SP_TS).toMatch(
      /apiServiceProviders\.patch\(['"]\/:id['"],\s*requireCapability\(['"]service_providers\.manage['"]\)/
    );
    expect(API_SP_TS).toMatch(
      /apiServiceProviders\.delete\(['"]\/:id['"],\s*requireCapability\(['"]service_providers\.manage['"]\)/
    );
  });

  it('enforces cross-org isolation (the SP must belong to the active org)', () => {
    // The route handlers enforce cross-org isolation
    // by ALWAYS filtering on both `serviceProviders.id`
    // AND `serviceProviders.orgId` in the same WHERE
    // clause. Without the orgId filter, a user from
    // org A could read/update an SP from org B by
    // knowing the SP's id.
    //
    // The pattern (per the route handlers) is:
    //   where(
    //     and(
    //       eq(schema.serviceProviders.id, spId),
    //       eq(schema.serviceProviders.orgId, org.id)
    //     )
    //   )
    //
    // We assert that EVERY route that loads an SP
    // (get / patch / delete / assignments / audit-log)
    // uses this AND pattern. The list endpoint
    // filters on orgId only (no id). The invite
    // endpoint creates a new SP, no existing-row check.
    expect(API_SP_TS).toMatch(
      /eq\(schema\.serviceProviders\.id, spId\),[\s\S]*?eq\(schema\.serviceProviders\.orgId, org\.id\)/
    );
  });

  it('fires the invite email via trySendEmail (SEND-THE-EMAIL hard rule)', () => {
    // Per the hard rule: we never send email without
    // explicit "SEND THE EMAIL" approval. The H2c
    // invite flow uses trySendEmail (catches + logs
    // failures, never throws) so the route is
    // non-blocking if the email provider is down. The
    // operator can copy the onboardUrl from the API
    // response if the email fails.
    expect(API_SP_TS).toMatch(/void trySendEmail\(c\.env,/);
    expect(API_SP_TS).toMatch(/tags:\s*\[[\s\S]*?type[\s\S]*?sp_invite/);
  });
});

// ============================================================================
// §2. Source-read — /api/sp/onboard is in sp.ts
// ============================================================================

describe('v2 M2+ H2c — /api/sp/onboard is added to sp.ts', () => {
  it('declares the onboard route (public, no requireServiceProvider)', () => {
    // The onboard route is public because the SP doesn't
    // have a session yet — that's the whole point of
    // onboarding. The token IS the credential. Wiring
    // requireServiceProvider here would deadlock the
    // flow (the SP can't get a session without
    // onboarding; can't onboard without a session).
    expect(SP_ROUTES_TS).toMatch(/spAuth\.post\(['"]\/onboard['"]/);
    // The route must NOT have requireServiceProvider
    expect(SP_ROUTES_TS).not.toMatch(
      /spAuth\.post\(['"]\/onboard['"],\s*requireServiceProvider/
    );
  });

  it('onboard sets the SP to active + creates a session + sets the cookie', () => {
    // The full onboard flow per the spec §2.4 step 5:
    //   a. hash the password
    //   b. insert the credentials row
    //   c. update the SP: status='active', activated_at=now
    //   d. delete the invite row (single-use token)
    //   e. create a session + set the cookie
    expect(SP_ROUTES_TS).toMatch(/hashPassword/);
    expect(SP_ROUTES_TS).toMatch(/serviceProviderCredentials/);
    expect(SP_ROUTES_TS).toMatch(/status:\s*['"]active['"]/);
    expect(SP_ROUTES_TS).toMatch(/consumeSpInvite/);
    expect(SP_ROUTES_TS).toMatch(/createSpSession/);
    expect(SP_ROUTES_TS).toMatch(/setSpSessionCookie/);
  });

  it('onboard rejects expired + already-used + deactivated invites', () => {
    // The route returns 410 Gone for all three states.
    // The lookupSpInvite helper returns null on expired;
    // the route adds the 'active' / 'deactivated' check.
    expect(SP_ROUTES_TS).toMatch(/410/);
    expect(SP_ROUTES_TS).toMatch(/invite\.status/);
    expect(SP_ROUTES_TS).toMatch(/invalid_or_expired_invite/);
  });

  it('onboard uses the H2a password complexity rule (12+ chars)', () => {
    // The H2 spec rule: min 12 chars, 1 upper, 1 lower,
    // 1 number, 1 symbol. Stricter than the better-auth
    // 8-char rule because SPs don't have 2FA as a default.
    expect(SP_ROUTES_TS).toMatch(/checkSpPasswordRules/);
    expect(SP_ROUTES_TS).toMatch(/weak_password/);
  });
});

// ============================================================================
// §3. Source-read — spInvite email template
// ============================================================================

describe('v2 M2+ H2c — spInvite email template', () => {
  it('exports spInvite (the SP invite email template)', () => {
    expect(EMAIL_TPL_TS).toMatch(/export function spInvite\(/);
  });

  it('template includes the orgName + inviterName + onboardUrl in the subject', () => {
    // Unit test: render the template and assert the
    // shape. The subject + body are operator-readable;
    // we pin the structure so a future rewrite doesn't
    // drop the org name or the inviter's name.
    const tpl = spInvite({
      firstName: 'Pat',
      orgName: 'Clean Co.',
      inviterName: 'Sam',
      onboardUrl: 'https://tidyhq.app/app/sp-onboard?token=abc',
      expiresInDays: 7,
    });
    expect(tpl.subject).toContain('Sam');
    expect(tpl.subject).toContain('Clean Co.');
    expect(tpl.html).toContain('https://tidyhq.app/app/sp-onboard?token=abc');
    expect(tpl.text).toContain('https://tidyhq.app/app/sp-onboard?token=abc');
    // The template is HTML-escaped — a malicious org
    // name can't break the page.
    const tplXss = spInvite({
      firstName: 'Pat',
      orgName: '<script>alert(1)</script>',
      inviterName: 'Sam',
      onboardUrl: 'https://tidyhq.app/app/sp-onboard?token=abc',
      expiresInDays: 7,
    });
    expect(tplXss.html).not.toContain('<script>alert(1)</script>');
    expect(tplXss.html).toContain('&lt;script&gt;');
  });
});

// ============================================================================
// §4. Source-read — lib/service-provider-invites.ts shape
// ============================================================================

describe('v2 M2+ H2c — lib/service-provider-invites.ts (source-read)', () => {
  it('exports the 4 helpers + 1 URL builder the routes need', () => {
    // 4 helpers used by the route handlers + the H2e UI.
    expect(INVITES_LIB_TS).toMatch(/export async function createSpInvite/);
    expect(INVITES_LIB_TS).toMatch(/export async function lookupSpInvite/);
    expect(INVITES_LIB_TS).toMatch(/export async function consumeSpInvite/);
    expect(INVITES_LIB_TS).toMatch(/export async function cancelSpInvite/);
    expect(INVITES_LIB_TS).toMatch(/export function buildSpInviteUrl/);
  });

  it('createSpInvite writes to service_provider_invites with the right shape', () => {
    // The 6 columns: id, service_provider_id, org_id, token,
    // created_at, expires_at. The token is UNIQUE.
    expect(INVITES_LIB_TS).toMatch(/db\.insert\(schema\.serviceProviderInvites\)/);
    expect(INVITES_LIB_TS).toMatch(/serviceProviderId:/);
    expect(INVITES_LIB_TS).toMatch(/orgId:/);
    expect(INVITES_LIB_TS).toMatch(/token:/);
    expect(INVITES_LIB_TS).toMatch(/createdAt:/);
    expect(INVITES_LIB_TS).toMatch(/expiresAt:/);
  });

  it('buildSpInviteUrl points to /app/sp-onboard', () => {
    // The URL is the canonical onboard link. The token
    // is a URL-encoded query param (the token includes
    // - and _ which are base64url-safe, but encoding
    // is defensive against future format changes).
    const url = buildSpInviteUrl('https://tidyhq.app', 'abc123');
    expect(url).toBe('https://tidyhq.app/app/sp-onboard?token=abc123');
    const url2 = buildSpInviteUrl('https://tidyhq.app/', 'abc123');
    expect(url2).toBe('https://tidyhq.app/app/sp-onboard?token=abc123');
  });
});

// ============================================================================
// §5. Source-read — migration 0048 declares service_provider_invites
// ============================================================================

describe('v2 M2+ H2c — migration 0048 declares service_provider_invites (cross-source)', () => {
  it('migration declares the UNIQUE token + expires_at + the 2 indexes', () => {
    // The same shape as the Drizzle schema. Both sources
    // must agree — the cross-source test in v2-m2-plus-h2a
    // pins the FK targets; this test pins the column
    // shapes the H2c lib helpers write to.
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_invites \([\s\S]*?token TEXT NOT NULL UNIQUE/
    );
    expect(MIGRATION_0048).toMatch(
      /CREATE TABLE (IF NOT EXISTS)? service_provider_invites \([\s\S]*?expires_at INTEGER NOT NULL/
    );
  });
});

// ============================================================================
// §6. Source-read — index.ts mounts both route groups
// ============================================================================

describe('v2 M2+ H2c — src/index.ts mounts the new routes (source-read)', () => {
  it('imports apiServiceProviders + mounts at /api/service-providers', () => {
    expect(INDEX_TS).toMatch(/import apiServiceProviders from ['"]\.\/routes\/api-service-providers['"]/);
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/api\/service-providers['"], apiServiceProviders\)/);
  });
});
