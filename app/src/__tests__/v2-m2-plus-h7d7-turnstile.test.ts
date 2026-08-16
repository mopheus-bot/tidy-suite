/**
 * Tests for v2 M2+ H7d.7 (2026-08-16) — Turnstile on
 * /portal/login.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gap #8:
 *   H7d.7 adds the Turnstile widget to the magic-link
 *   form (the H7d.5 password form gets it too) on
 *   /portal/login. Reuses the H1a `auth-turnstile.ts`
 *   helper + the `turnstileSiteKey(env)` + the
 *   `.cf-turnstile` CSS. Server-side validation in the
 *   magic-link/request + customer/login routes. When
 *   the env vars are unset, the widget is hidden + the
 *   validation is skipped (the H1a pattern).
 *
 * H7d.7 test scope (~4 new tests, target 1415 -> 1419):
 *   - 1 source-read on customer.ts: the verifyTurnstile
 *     call in the magic-link/request route + the
 *     customer/login route
 *   - 1 source-read on portal.ts: the Turnstile widget
 *     divs render in both forms + the JS bundle is
 *     loaded
 *   - 1 source-read on portal.ts: the submit scripts
 *     gate on the shared window.portalTurnstileSolved
 *     flag + send the cf-turnstile-response field
 *   - 1 source-read on portal-render.ts: the
 *     turnstileSiteKey field on PortalShellArgs + the
 *     JS bundle conditional script tag
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const CUSTOMER_TS = readFileSync(join(APP_DIR, 'src/routes/customer.ts'), 'utf-8');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);

describe('v2 M2+ H7d.7 — Turnstile on /portal/login (2026-08-16)', () => {
  // ------------------------------------------------------------------
  // §1. customer.ts — server-side Turnstile validation
  // ------------------------------------------------------------------
  describe('customer.ts — server-side Turnstile validation in magic-link/request + customer/login', () => {
    it('the magic-link/request route calls verifyTurnstile + returns 403 turnstile_failed on failure', () => {
      // The route imports verifyTurnstile.
      expect(CUSTOMER_TS).toMatch(
        /import \{ verifyTurnstile \} from ['"]\.\.\/lib\/auth-turnstile['"]/
      );
      // The route calls verifyTurnstile with the token
      // from the cf-turnstile-response field.
      const mlRoute = CUSTOMER_TS.match(
        /customer\.post\(['"]\/magic-link\/request['"][\s\S]*?customer\.post\(['"]\/magic-link\/verify['"]/
      );
      expect(mlRoute, 'magic-link/request route must exist').toBeTruthy();
      expect(mlRoute![0]).toMatch(/verifyTurnstile\(c\.env, turnstileToken, ip\)/);
      // The route returns 403 turnstile_failed on failure.
      expect(mlRoute![0]).toMatch(/error: 'turnstile_failed'[\s\S]*?403/);
    });

    it('the customer/login route calls verifyTurnstile + returns 403 turnstile_failed on failure', () => {
      // The login route calls verifyTurnstile.
      const loginRoute = CUSTOMER_TS.match(
        /customer\.post\(['"]\/login['"][\s\S]*?customer\.post\(['"]\/logout['"]/
      );
      expect(loginRoute, 'login route must exist').toBeTruthy();
      expect(loginRoute![0]).toMatch(/verifyTurnstile\(c\.env, turnstileToken, ip\)/);
      // The route returns 403 turnstile_failed on failure.
      expect(loginRoute![0]).toMatch(/error: 'turnstile_failed'[\s\S]*?403/);
    });
  });

  // ------------------------------------------------------------------
  // §2. portal.ts — the Turnstile widget divs + JS bundle
  // ------------------------------------------------------------------
  describe('portal.ts — the Turnstile widget divs render + the JS bundle is loaded', () => {
    it('renderLoginPage accepts turnstileSiteKey + renders 2 .cf-turnstile widget divs (one per form)', () => {
      // The renderLoginPage signature includes the
      // turnstileSiteKey parameter.
      expect(PORTAL_TS).toMatch(
        /function renderLoginPage\(args: \{ prefillEmail\?: string; errorMessage\?: string \| null; turnstileSiteKey\?: string \| null \}/
      );
      // The widget div is defined as a constant +
      // interpolated into the template twice (once for
      // the magic-link form, once for the password
      // form). The literal definition uses the
      // .cf-turnstile class + the onPortalTurnstile
      // callbacks. The 2 interpolations appear as
      // `<div class="turnstile-wrapper">${turnstileWidget}</div>`
      // (1 per form).
      expect(PORTAL_TS).toMatch(/<div class="cf-turnstile"/);
      const widgetUses = PORTAL_TS.match(/<div class="turnstile-wrapper">\$\{turnstileWidget\}<\/div>/g) || [];
      expect(widgetUses.length, 'widget should be rendered in 2 forms (magic-link + password)').toBe(2);
    });

    it('the route passes turnstileSiteKey(c.env) to renderLoginPage + the JS bundle is loaded', () => {
      // The route imports turnstileSiteKey from auth-turnstile.
      expect(PORTAL_TS).toMatch(
        /import \{ turnstileSiteKey \} from ['"]\.\.\/lib\/auth-turnstile['"]/
      );
      // The route calls turnstileSiteKey(c.env).
      expect(PORTAL_TS).toMatch(
        /turnstileSiteKey: turnstileSiteKey\(c\.env\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §3. portal.ts — the submit scripts gate on the Turnstile flag
  // ------------------------------------------------------------------
  describe('portal.ts — the submit scripts gate on the shared window.portalTurnstileSolved flag', () => {
    it('the shared Turnstile state is on window + the submit handlers block when the widget is unsolved', () => {
      // The shared state.
      expect(PORTAL_TS).toMatch(/window\.portalTurnstileSiteKey/);
      expect(PORTAL_TS).toMatch(/window\.portalTurnstileSolved/);
      // The success callback.
      expect(PORTAL_TS).toMatch(/window\.onPortalTurnstileSuccess/);
      // The magic-link submit gates on the flag.
      expect(PORTAL_TS).toMatch(
        /window\.portalTurnstileSiteKey && !window\.portalTurnstileSolved/
      );
      // The password submit also gates on the flag.
      // (Both forms use the same pattern; the test
      // accepts 2+ matches.)
      const gateMatches = PORTAL_TS.match(
        /window\.portalTurnstileSiteKey && !window\.portalTurnstileSolved/g
      ) || [];
      expect(gateMatches.length, 'both forms gate on the shared flag').toBeGreaterThanOrEqual(2);
    });

    it('the submit scripts send the cf-turnstile-response field in the request body', () => {
      // The magic-link form sends the field.
      expect(PORTAL_TS).toMatch(
        /JSON\.stringify\(\{ email: email, 'cf-turnstile-response': tsValue \}\)/
      );
      // The password form sends the field.
      expect(PORTAL_TS).toMatch(
        /JSON\.stringify\(\{ email: email, password: password, 'cf-turnstile-response': tsValue \}\)/
      );
    });
  });

  // ------------------------------------------------------------------
  // §4. portal-render.ts — the turnstileSiteKey field + the JS bundle
  // ------------------------------------------------------------------
  describe('portal-render.ts — the turnstileSiteKey field + the JS bundle conditional script tag', () => {
    it('PortalShellArgs has the turnstileSiteKey field + the shell conditionally loads the Turnstile JS bundle', () => {
      // The field on the args.
      expect(PORTAL_RENDER_TS).toMatch(
        /turnstileSiteKey\?: string \| null/
      );
      // The shell conditionally loads the Turnstile
      // JS bundle (when the site key is set).
      expect(PORTAL_RENDER_TS).toMatch(
        /turnstileSiteKey \? '<script src="https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js"/
      );
    });
  });
});
