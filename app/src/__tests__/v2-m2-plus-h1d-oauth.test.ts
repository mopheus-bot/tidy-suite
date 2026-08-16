/**
 * Tests for v2 M2+ H1d (2026-08-15) — additional OAuth providers.
 *
 * Per DB-HARDEN.md §0.6 (target +3 tests for H1d):
 *   - 1 source-read test: auth.ts has GitHub + Microsoft OAuth
 *     providers enabled (env-gated, matching the existing
 *     Google pattern)
 *   - 1 source-read test: routes/app.ts has the "Or continue
 *     with" divider + the OAuth buttons in renderSignIn
 *   - 1 source-read test: /app/settings/security renders the
 *     connected-accounts list with Disconnect per provider
 *
 * Why source-read + unit (no end-to-end):
 *   The OAuth round-trip itself is end-to-end tested by
 *   better-auth themselves. Our H1d tests focus on the
 *   parts WE own: the provider config, the UI surfaces,
 *   and the page wiring. The live-verify (verify-h1d-oauth.cjs)
 *   walks through the visual state (sign-in page renders
 *   the buttons, settings page renders the connected list)
 *   in a real browser session.
 *
 * Scope of H1d (the slice):
 *   - auth.ts: github + microsoft added to socialProviders
 *     (env-gated, matches the existing google pattern)
 *   - env.ts: GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET +
 *     MICROSOFT_CLIENT_ID + MICROSOFT_CLIENT_SECRET
 *   - routes/app.ts: renderOAuthButtons helper + the
 *     "Or continue with" divider + 2-3 buttons (depends
 *     on which providers are env-enabled)
 *   - routes/app.ts: /app/settings/security now queries
 *     the `account` table + renders the connected list
 *     (CONNECTED / NOT LINKED / NOT AVAILABLE) + a
 *     Disconnect button per linked provider
 *   - routes/app.ts: POST /app/settings/security/unlink
 *     server-side wrapper around better-auth's unlink-account
 *   - page.ts: .oauth-button + .oauth-divider +
 *     .settings-connected-list CSS
 *
 * Deferred to H1.1 per Q1.3: Apple Sign-In ($99/yr Apple
 * Developer account + consumer-market focus that's not
 * relevant for B2B SaaS today).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const AUTH_TS = readFileSync(join(APP_DIR, 'src/lib/auth.ts'), 'utf-8');
const ENV_TS = readFileSync(join(APP_DIR, 'src/lib/env.ts'), 'utf-8');
const APP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');

// ============================================================================
// §1. AUTH.TS — GitHub + Microsoft OAuth providers
// ============================================================================

describe('v2 M2+ H1d — auth.ts OAuth providers (source-read)', () => {
  it('has github + microsoft enabled in the socialProviders object (env-gated)', () => {
    // Per DB-HARDEN.md §1.3: each provider is enabled IFF
    // both client id + secret are set. The H1d slice adds
    // GitHub + Microsoft to the existing Google config.
    // The pattern is `...(githubEnabled ? { github: {...} } : {})`
    // and `...(microsoftEnabled ? { microsoft: {...} } : {})`
    // so the providers are gated on env vars (no broken
    // CTAs when the env vars are unset).
    expect(AUTH_TS).toMatch(
      /\.\.\.\(githubEnabled\s*\?\s*\{[\s\S]*?github:\s*\{[\s\S]*?clientId:\s*env\.GITHUB_CLIENT_ID!/
    );
    expect(AUTH_TS).toMatch(
      /\.\.\.\(microsoftEnabled\s*\?\s*\{[\s\S]*?microsoft:\s*\{[\s\S]*?clientId:\s*env\.MICROSOFT_CLIENT_ID!/
    );
    // The Microsoft provider uses tenantId 'common' so any
    // Microsoft account (personal + work + school) can sign
    // in. When we lock to a specific Entra ID tenant, change
    // this to the tenant's GUID.
    expect(AUTH_TS).toMatch(/microsoft:[\s\S]*?tenantId:\s*'common'/);
  });

  it('env.ts has the 4 new env vars (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET)', () => {
    // Per §1.3, these are public vars (client IDs aren't
    // secrets) but the convention is to set client secrets
    // via `wrangler secret put`. The Env interface declares
    // them as optional (gated on both being set).
    expect(ENV_TS).toMatch(/GITHUB_CLIENT_ID\?:\s*string/);
    expect(ENV_TS).toMatch(/GITHUB_CLIENT_SECRET\?:\s*string/);
    expect(ENV_TS).toMatch(/MICROSOFT_CLIENT_ID\?:\s*string/);
    expect(ENV_TS).toMatch(/MICROSOFT_CLIENT_SECRET\?:\s*string/);
  });
});

// ============================================================================
// §2. ROUTES/APP.TS — OAuth buttons in renderSignIn
// ============================================================================

describe('v2 M2+ H1d — routes/app.ts OAuth buttons (source-read)', () => {
  it('renderOAuthButtons renders the "Or continue with" divider + 2-3 OAuth buttons', () => {
    // Per §1.5.3 + §1.5.4 + §1.5.7: the divider + the OAuth
    // buttons ship in H1d. The helper takes a `providers`
    // object with the 3 flags (google, github, microsoft) +
    // a `callbackURL` and returns the divider + the buttons.
    expect(APP_ROUTES_TS).toMatch(/function renderOAuthButtons\(/);
    expect(APP_ROUTES_TS).toMatch(/Or continue with/);
    // The divider + 3 buttons are referenced (Google, GitHub,
    // Microsoft). Each button is an <a> linking to
    // /api/auth/sign-in/social?provider=<id>&callbackURL=...
    // The provider id is interpolated via escape(), so the
    // regex is permissive.
    expect(APP_ROUTES_TS).toMatch(/href="\/api\/auth\/sign-in\/social\?provider=\$\{escape\(p\.id\)\}/);
    // The 3 provider entries in the helper's `enabled` array.
    expect(APP_ROUTES_TS).toMatch(/id: 'google'/);
    expect(APP_ROUTES_TS).toMatch(/id: 'github'/);
    expect(APP_ROUTES_TS).toMatch(/id: 'microsoft'/);
    // renderSignIn accepts the new `oauthProviders` arg.
    expect(APP_ROUTES_TS).toMatch(
      /function renderSignIn\([^)]*oauthProviders[^)]*\)/
    );
  });

  it('the /app/settings/security page renders the connected-accounts list with Disconnect per provider', () => {
    // Per §1.5.10: the Connected accounts card now renders
    // a list of providers (CONNECTED / NOT LINKED / NOT
    // AVAILABLE) + a Disconnect button per linked provider.
    // The page handler queries the `account` table for
    // distinct providerId values; the render function
    // shows 3 states.
    expect(APP_ROUTES_TS).toMatch(/connectedProviders:\s*string\[\]/);
    // Disconnect button + confirm() dialog + POST to the
    // unlink endpoint.
    expect(APP_ROUTES_TS).toMatch(/btn-unlink/);
    expect(APP_ROUTES_TS).toMatch(/\/app\/settings\/security\/unlink/);
    // Server-side unlink wrapper around better-auth's
    // unlink-account endpoint.
    expect(APP_ROUTES_TS).toMatch(
      /app\.post\('\/settings\/security\/unlink'/
    );
  });
});

// ============================================================================
// §3. PAGE.TS — brand CSS
// ============================================================================

describe('v2 M2+ H1d — page.ts brand CSS (source-read)', () => {
  it('has the .oauth-button + .oauth-divider + .settings-connected-list CSS classes', () => {
    // The 3 new CSS classes for H1d (per §1.6):
    //   - .oauth-button: the per-provider button
    //   - .oauth-divider: the "Or continue with" rule
    //   - .settings-connected-list: the per-provider rows
    //     on /app/settings/security
    expect(PAGE_TS).toMatch(/\.oauth-button\s*\{/);
    expect(PAGE_TS).toMatch(/\.oauth-divider\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-connected-list\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-connected-row\s*\{/);
  });
});
