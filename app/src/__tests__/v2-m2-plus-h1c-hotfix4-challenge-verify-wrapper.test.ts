/**
 * v2 M2+ H1c.hotfix4 (2026-08-25) — server-side wrapper for
 * /api/auth/two-factor/verify-totp.
 *
 * The challenge form's JS used to call /api/auth/two-factor/verify-totp
 * directly via fetch. better-auth's verify-totp endpoint REQUIRES the
 * Origin header — returns 403 MISSING_OR_NULL_ORIGIN if missing. Some
 * contexts (curl, sandboxed iframes, certain mobile webviews) don't
 * send Origin on the same-origin POST.
 *
 * The fix: add /app/2fa-challenge/verify that proxies the request to
 * better-auth with explicit Origin + cookie forwarding. The challenge
 * form posts to the wrapper; the wrapper takes care of better-auth's
 * Origin requirement.
 *
 * This file is the source-read assertion that the fix is in place.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const APP_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');

describe('H1c.hotfix4 — /app/2fa-challenge/verify wrapper route', () => {
  it('registers a POST /2fa-challenge/verify route', () => {
    expect(APP_TS).toMatch(/app\.post\(['"]\/2fa-challenge\/verify['"]/);
  });

  it('forwards Origin explicitly in the inner request', () => {
    // The wrapper must set the Origin header that better-auth
    // requires — otherwise the inner call returns 403. The
    // pattern matches the H1c.hotfix enable wrapper: read
    // c.req.header('origin') and fall back to apiBase.
    const wrapperBlock = APP_TS.match(
      /app\.post\(['"]\/2fa-challenge\/verify['"][\s\S]{0,3000}?return new Response\(verifyResp\.body,\s*\{[\s\S]{0,200}?status:/
    );
    expect(wrapperBlock).not.toBeNull();
    expect(wrapperBlock![0]).toMatch(/origin\s*[:=]/);
    expect(wrapperBlock![0]).toMatch(/c\.req\.header\(['"]origin['"]\)/);
  });

  it('forwards the cookie from the outer request', () => {
    // The two_factor cookie set by better-auth on the sign-in
    // must be present in the inner call. Without it, better-auth
    // can't identify which user is verifying.
    const wrapperBlock = APP_TS.match(
      /app\.post\(['"]\/2fa-challenge\/verify['"][\s\S]{0,3000}?return new Response\(verifyResp\.body,\s*\{[\s\S]{0,200}?status:/
    );
    expect(wrapperBlock).not.toBeNull();
    expect(wrapperBlock![0]).toMatch(/cookie:\s*c\.req\.header\(['"]cookie['"]\)/);
  });

  it('forwards better-auth response verbatim (status + headers + body)', () => {
    // The Set-Cookie headers carry the new session token. The
    // handler must preserve them on the same-origin response.
    // The regex captures the wrapper up to the return statement;
    // we check the FILE for the verbatim status forward since
    // the regex match ends at `status:`.
    const wrapperBlock = APP_TS.match(
      /app\.post\(['"]\/2fa-challenge\/verify['"][\s\S]{0,3000}?return new Response\(verifyResp\.body/
    );
    expect(wrapperBlock).not.toBeNull();
    expect(wrapperBlock![0]).toMatch(/verifyResp\.headers\.forEach/);
    // The `status: verifyResp.status` is just past the regex
    // match endpoint; check the file directly.
    expect(APP_TS).toMatch(/return new Response\(verifyResp\.body,\s*\{[\s\S]{0,200}?status:\s*verifyResp\.status/);
  });

  it('validates the code is a 6-digit string before forwarding', () => {
    // Defense-in-depth — reject obviously bad codes locally so
    // the user gets a 400 from us instead of a 401 from
    // better-auth (less noisy in the network tab).
    const wrapperBlock = APP_TS.match(
      /app\.post\(['"]\/2fa-challenge\/verify['"][\s\S]{0,3000}?return new Response\(verifyResp\.body,\s*\{[\s\S]{0,200}?status:/
    );
    expect(wrapperBlock).not.toBeNull();
    expect(wrapperBlock![0]).toMatch(/\[0-9\]\{6\}/);
  });
});

describe('H1c.hotfix4 — challenge form posts to the wrapper', () => {
  it('the challenge-form IIFE posts to /app/2fa-challenge/verify', () => {
    // The challenge form is the one inside renderTwoFactorChallengeView.
    // Find that function and assert it uses the wrapper URL.
    const fn = APP_TS.indexOf('function renderTwoFactorChallengeView(');
    expect(fn).toBeGreaterThan(-1);
    const block = APP_TS.slice(fn, fn + 10000);
    expect(block).toMatch(/fetch\(['"]\/app\/2fa-challenge\/verify['"]/);
    // Regression guard: the form must NOT post to the
    // unwrapped endpoint anymore.
    expect(block).not.toMatch(/fetch\(['"]\/api\/auth\/two-factor\/verify-totp['"]/);
  });
});
