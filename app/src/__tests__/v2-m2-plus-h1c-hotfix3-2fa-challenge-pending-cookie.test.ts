/**
 * v2 M2+ H1c.hotfix3 (2026-08-17) — the /app/2fa-challenge
 * handler must accept a pending `tidy.two_factor` cookie
 * (set by better-auth's twoFactor plugin on credential
 * sign-in when the user has 2FA enabled) and render the
 * challenge form, even when no full session exists.
 *
 * The 2026-08-17 bug the user reported ("I can't log in
 * still"): the handler did `c.get('user')` and 302'd to
 * `/app/sign-in` when no user was found. But the legitimate
 * 2FA sign-in flow NEVER has a full session at this point
 * — only the pending 2FA cookie. So the handler always
 * 302'd in the legitimate 2FA sign-in path, and the 302
 * target (`/app/sign-in`) was a 404 (the actual sign-in
 * form is on `/app`). Every 2FA-enabled user landed on a
 * 404 after sign-in.
 *
 * The fix: detect the `tidy.two_factor` cookie in the
 * request and render the challenge form when present.
 * better-auth's `/api/auth/two-factor/verify-totp` reads
 * the cookie internally to know which user is verifying,
 * so we don't need a user object on this page.
 *
 * The fix also adds a `/app/sign-in` → `/app` alias
 * (safety net) so the 6 other legacy `/app/sign-in`
 * redirects in the codebase stop 404ing. See the
 * second describe block.
 *
 * These are source-read assertions — they confirm the
 * fix is in the deployed code. The full sign-in-with-2FA
 * round-trip is covered by the live-verify script (see
 * `scripts/verify-h1c-hotfix3-2fa-signin.mjs` or the
 * equivalent verify path).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');

/**
 * Extract the body of the `/2fa-challenge` handler so the
 * assertions are scoped to the right code block. The handler
 * is the only `app.get('/2fa-challenge', ...)` route.
 */
function extract2faChallengeHandler(): string {
  const start = APP_TS.indexOf("app.get('/2fa-challenge'");
  if (start === -1) {
    throw new Error('Could not find /2fa-challenge handler in app.ts');
  }
  // Find the matching `});` that closes the app.get call.
  // We look for the FIRST `});` after the start, scanning
  // from there. The handler has no nested `app.get(`, so
  // a simple forward search works.
  const end = APP_TS.indexOf('});', start);
  if (end === -1) {
    throw new Error('Could not find end of /2fa-challenge handler in app.ts');
  }
  return APP_TS.slice(start, end + 3);
}

describe('H1c.hotfix3 — /app/2fa-challenge handler accepts pending 2FA cookie', () => {
  it('handler exists in app.ts', () => {
    const handler = extract2faChallengeHandler();
    expect(handler).toBeTruthy();
  });

  it('checks for a pending tidy.two_factor cookie when no user is set', () => {
    const handler = extract2faChallengeHandler();
    // The handler must check for a `tidy.two_factor` cookie.
    // The source uses a regex literal `tidy\.two_factor=` to
    // match the cookie name in the Cookie header. Look for
    // the cookie name (escaped) as a substring.
    expect(handler).toContain('tidy\\.two_factor=');
  });

  it('renders renderTwoFactorChallengeView when the cookie is present', () => {
    const handler = extract2faChallengeHandler();
    // The cookie-present branch should call renderTwoFactorChallengeView
    // and return 200 (not 302). Search the full handler — there are
    // TWO renderTwoFactorChallengeView calls (cookie branch + the
    // user.twoFactorEnabled branch); the cookie branch is the one
    // that comes AFTER the cookie regex test.
    const cookieIdx = handler.indexOf('tidy\\.two_factor=');
    expect(cookieIdx).toBeGreaterThan(-1);
    const afterCookie = handler.slice(cookieIdx);
    expect(afterCookie).toMatch(/renderTwoFactorChallengeView\(/);
    // The branch should return c.html(...) with status 200.
    expect(afterCookie).toMatch(/c\.html\(/);
    // The branch should use email: '' (no user object).
    expect(afterCookie).toMatch(/email: ''/);
  });

  it('no longer redirects to /app/sign-in on no-user-no-cookie (changed to /app)', () => {
    const handler = extract2faChallengeHandler();
    // The OLD bug was: `return c.redirect('/app/sign-in?b=' + Date.now(), 302)`
    // The NEW behavior: redirect to `/app?b=...` (the actual sign-in form).
    // The handler should NOT contain the old path.
    expect(handler).not.toMatch(/c\.redirect\(['"`]?\/app\/sign-in\?/);
    // The new redirect target must be `/app?b=`.
    expect(handler).toMatch(/c\.redirect\(['"`]?\/app\?b=/);
  });

  it('still 302s to /app/2fa-enroll?required=1 when user is set but 2FA is not enabled', () => {
    const handler = extract2faChallengeHandler();
    expect(handler).toMatch(/\/app\/2fa-enroll\?required=1&b=/);
  });

  it('still renders the challenge form with user.email when user + 2FA are set', () => {
    const handler = extract2faChallengeHandler();
    expect(handler).toMatch(/renderTwoFactorChallengeView\(\{[\s\S]*?email: user\.email/);
  });
});

describe('H1c.hotfix3 — /app/sign-in alias route', () => {
  it('handler exists in app.ts', () => {
    expect(APP_TS).toMatch(/app\.get\(['"`]\/sign-in['"`]/);
  });

  it('302s to /app (the actual sign-in form) with bfcache-bust', () => {
    // Find the /sign-in handler body.
    const start = APP_TS.indexOf("app.get('/sign-in'");
    if (start === -1) {
      // Try with double quotes
      const alt = APP_TS.indexOf('app.get("/sign-in"');
      expect(alt).toBeGreaterThan(-1);
      return;
    }
    const end = APP_TS.indexOf('});', start);
    const handler = APP_TS.slice(start, end + 3);
    expect(handler).toMatch(/c\.redirect\(['"`]?\/app\?b=/);
  });
});
