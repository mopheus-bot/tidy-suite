/**
 * v2 M2+ H1c (2026-08-17) — sign-in form handles the
 * twoFactorRedirect case.
 *
 * Per DB-HARDEN.md §1.3 (H1c TOTP MFA): when a user with
 * 2FA enabled submits email+password on /app/sign-in,
 * better-auth's twoFactor plugin returns 200 with the
 * body containing twoFactorRedirect: true (no session
 * cookie, no token). The user has to verify a TOTP code
 * at /app/2fa-challenge before the session is created.
 *
 * The 2026-08-17 bug: the sign-in form's JS just polled
 * /api/auth/get-session for 2s. No session ever
 * appeared (gated behind TOTP). The polling timed out,
 * navigated to /app, /app saw no session, 302'd to
 * /app/sign-in. The user was back on the sign-in form
 * with no error message — "the page just reloaded and
 * didn't log me in."
 *
 * The fix: read the response body, check for
 * twoFactorRedirect, and navigate to /app/2fa-challenge
 * immediately. This file is the source-read assertion
 * that the fix is in place.
 *
 * The full sign-in-with-2FA flow (Playwright) is
 * covered by the verify scripts; this file is the
 * cheap source-read that catches regressions.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');

describe('H1c — sign-in form handles the twoFactorRedirect case', () => {
  // Extract the sign-in form's submit handler so the
  // assertions are scoped to the right code block.
  // The handler is the IIFE that wraps the form's
  // submit listener; the closing `})();` is the
  // expected end-marker.
  function extractSigninHandler() {
    // The sign-in form's submit handler is the only
    // one that calls fetch('/api/auth/sign-in/email').
    const start = APP_TS.indexOf("var endpoint = mode === 'signin' ? '/api/auth/sign-in/email'");
    if (start === -1) {
      throw new Error('Could not find sign-in endpoint reference in app.ts');
    }
    // Walk back to find the form.addEventListener('submit', async function (e) {
    const submitStart = APP_TS.lastIndexOf("form.addEventListener('submit'", start);
    if (submitStart === -1) {
      throw new Error('Could not find form submit listener in app.ts');
    }
    // Find the matching end of the async function. The
    // handler ends with `} catch (err) { ... } finally { ... }`
    // and a `});` for the addEventListener call. We look
    // for the `});` that closes the addEventListener.
    const rest = APP_TS.slice(submitStart);
    // Find the first `});` after the `})();` that closes
    // the IIFE — too brittle. Instead, just take a 4KB
    // window from the submitStart.
    return rest.slice(0, 8000);
  }

  it('reads the response body via await res.json()', () => {
    const handler = extractSigninHandler();
    expect(handler).toMatch(/var data = null;\s*try \{ data = await res\.json\(\); \}/);
  });

  it('checks for twoFactorRedirect in the response body', () => {
    const handler = extractSigninHandler();
    expect(handler).toMatch(/if \(data && data\.twoFactorRedirect\)/);
  });

  it('navigates to /app/2fa-challenge on twoFactorRedirect: true', () => {
    const handler = extractSigninHandler();
    expect(handler).toMatch(/window\.location\.replace\(['"]\/app\/2fa-challenge/);
  });

  it('falls through to waitForSessionThenNavigate when NOT twoFactorRedirect', () => {
    // The existing race-fix logic should still be
    // there for the non-2FA sign-in case.
    const handler = extractSigninHandler();
    expect(handler).toMatch(/waitForSessionThenNavigate\(20, 100\)/);
  });

  it('uses window.location.replace (not href) for the 2FA challenge navigation', () => {
    // The replace() pattern is the convention in this
    // file (no back-button state — the sign-in form is
    // the dead end) and forces a hard navigation.
    const handler = extractSigninHandler();
    expect(handler).toMatch(/window\.location\.replace\(['"]\/app\/2fa-challenge/);
    // The href pattern would be a regression (the
    // bfcache bypass is part of the fix).
    expect(handler).not.toMatch(/window\.location\.href\s*=\s*['"]\/app\/2fa-challenge/);
  });

  it('appends a bfcache-bust query string to the challenge navigation', () => {
    const handler = extractSigninHandler();
    // The bfcache-bust `?b=<ts>` is the same pattern as
    // the other navigations in this file (see
    // waitForSessionThenNavigate, the 2fa-challenge
    // form, etc.). Without it, the browser might
    // restore a cached /app/2fa-challenge page from a
    // previous session.
    expect(handler).toMatch(/window\.location\.replace\(['"]\/app\/2fa-challenge\?b=['"]\s*\+\s*Date\.now\(\)\)/);
  });

  it('the 2FA challenge page is in the gate allow-list (so the user can reach it)', () => {
    // The requireMfaComplete gate has an allow-list of
    // paths the 2FA user can reach. /app/2fa-challenge
    // MUST be in that list — otherwise the gate would
    // 302 the user back to /app/2fa-enroll and they'd
    // be stuck. (Confirmed by the H1c spec — the page
    // is on the allow-list at line ~156.)
    expect(APP_TS).toMatch(/path === ['"]\/app\/2fa-challenge['"]/);
  });
});

describe('H1c — sign-in form is regression-protected', () => {
  it('does NOT silently swallow the twoFactorRedirect case (regression guard)', () => {
    // A future change that removes the twoFactorRedirect
    // check would re-introduce the "page just reloads"
    // bug. This test asserts the check is present.
    expect(APP_TS).toMatch(/twoFactorRedirect/);
  });
});
