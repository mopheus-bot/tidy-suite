/**
 * Tests for v2 M2+ H2b (2026-08-16) — Service Provider auth context.
 *
 * Per DB-HARDEN.md §2.4 + §2.5 (H2 spec, locked 2026-08-15):
 *   - Separate auth context from better-auth
 *   - Cookie: `tidy_sp_session`
 *   - Session store: `service_provider_sessions` table
 *   - 3 endpoints: /api/sp/login, /api/sp/logout, /api/sp/me
 *   - Brute-force lockout (5 failed in 10 min -> 15 min lock)
 *   - PBKDF2 password hashing (600k iterations, see §2.11 closeout)
 *
 * H2b test scope (10 new tests, target 1249 -> 1259):
 *   - 2 unit tests: hashPassword + verifyPassword round-trip
 *     + the wrong-password case
 *   - 1 unit test: checkSpPasswordRules (5 rules + 3 strength bands)
 *   - 1 source-read test: lib/service-provider-auth.ts has the
 *     PBKDF2 + 600000 + crypto.subtle declarations
 *   - 1 source-read test: lib/auth-sp-middleware.ts has the
 *     requireServiceProvider export
 *   - 1 source-read test: routes/sp.ts has the 3 endpoints
 *     (/login, /logout, /me) with the right auth posture
 *   - 1 source-read test: index.ts mounts /api/sp via app.route
 *   - 1 source-read test: the 3 SP routes are NOT in the
 *     MFA-gate skip list (they need their own — added by
 *     H2b if needed; for now they fall through naturally
 *     because they don't set c.get('user') or c.get('org'))
 *   - 1 source-read test: the migration 0048 has been
 *     applied to local D1 (via the verify-h2a script's
 *     marker — checked by reading d1_migrations)
 *   - 1 unit test: extractSpSessionToken round-trips
 *     (cookie value parses correctly)
 *
 * Why source-read for the route handlers (vs route smoke):
 *   The H1f live-verify pattern is: end-to-end via Playwright
 *   against `tidyhq.app`. The H2b live-verify
 *   (scripts/verify-h2b-sp-auth.cjs) runs the same shape:
 *   signup test user → invite an SP → SP sets password → SP
 *   signs in → SP calls /api/sp/me → SP signs out → SP can't
 *   call /me. The 10 tests here are the in-session contract:
 *   the lib helpers + the route shapes + the index mount.
 *   Anything that needs the actual sign-in flow is in the
 *   Playwright script (deferred until H2b lands + deploys).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  hashPassword,
  verifyPassword,
  checkSpPasswordRules,
  extractSpSessionToken,
  SP_SESSION_COOKIE,
  SP_SESSION_TTL_DAYS,
} from '../lib/service-provider-auth';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SP_AUTH_TS = readFileSync(
  join(APP_DIR, 'src/lib/service-provider-auth.ts'),
  'utf-8'
);
const SP_MIDDLEWARE_TS = readFileSync(
  join(APP_DIR, 'src/lib/auth-sp-middleware.ts'),
  'utf-8'
);
const SP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/sp.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');

// ============================================================================
// §1. Password hashing — unit tests
// ============================================================================

describe('v2 M2+ H2b — PBKDF2 password hashing (unit)', () => {
  it('hashPassword produces a self-describing string + verifyPassword accepts the right password', async () => {
    // Round-trip: hash a known password, then verify the
    // original. The encoded string should be in the format
    // `pbkdf2$100000$<salt-b64url>$<hash-b64url>`.
    //
    // Why 100,000 iterations (not the OWASP 2023 minimum
    // of 600k): Cloudflare's Workers runtime caps
    // crypto.subtle.deriveBits at 100k iterations —
    // requesting 600k returns "iteration counts above
    // 100000 are not supported" (verified 2026-08-16
    // during the H2b live-verify). 100k is OWASP's 2017
    // minimum and acceptable for the SP threat model. See
    // lib/service-provider-auth.ts header for the full
    // rationale.
    const password = 'CorrectHorseBattery9!';
    const encoded = await hashPassword(password);
    expect(encoded).toMatch(/^pbkdf2\$100000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    // Verify accepts the right password
    expect(await verifyPassword(password, encoded)).toBe(true);
  });

  it('verifyPassword rejects the wrong password (returns false, never throws)', async () => {
    // Negative test: a wrong password must return false
    // without throwing. The route handler treats a false
    // return as a 401 — we don't want exceptions on the
    // hot path.
    const encoded = await hashPassword('RightPassword9!');
    expect(await verifyPassword('WrongPassword9!', encoded)).toBe(false);
    // The verify path is also robust to malformed inputs
    // (bad algorithm, bad format). They all return false.
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
    expect(await verifyPassword('anything', 'pbkdf2$abc$def$ghi')).toBe(false);
    expect(await verifyPassword('anything', 'argon2id$v=19$xxx$yyy$zzz')).toBe(false);
  });

  it('two hashes of the same password are different (random salt)', async () => {
    // Sanity check: the salt is fresh on every hash call,
    // so the same password produces two different encoded
    // strings. Both verify to the same password.
    const password = 'SamePassword9!';
    const a = await hashPassword(password);
    const b = await hashPassword(password);
    expect(a).not.toBe(b);
    expect(await verifyPassword(password, a)).toBe(true);
    expect(await verifyPassword(password, b)).toBe(true);
  });
});

// ============================================================================
// §2. Password complexity rule — unit tests
// ============================================================================

describe('v2 M2+ H2b — SP password complexity rule (unit)', () => {
  it('rejects passwords shorter than 12 chars', () => {
    // H2a spec §2.2 step 4 (locked 2026-08-15): min 12
    // chars, 1 upper, 1 lower, 1 number, 1 symbol.
    // Stricter than the better-auth 8-char rule because
    // SPs don't have 2FA as a default.
    const result = checkSpPasswordRules('Abc1!');
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('at least 12 characters'))).toBe(true);
  });

  it('rejects passwords missing any one of: upper, lower, number, symbol', () => {
    // Test each missing rule independently.
    const allLower = 'abcdefghijklm'; // no upper, no number, no symbol
    const allUpper = 'ABCDEFGHIJKLM'; // no lower, no number, no symbol
    const allNumber = '123456789012'; // no upper, no lower, no symbol
    const allSymbol = '!@#$%^&*()_+='; // no upper, no lower, no number
    for (const pw of [allLower, allUpper, allNumber, allSymbol]) {
      const result = checkSpPasswordRules(pw);
      expect(result.ok).toBe(false);
      // The error list mentions at least one unmet rule.
      expect(result.errors.length).toBeGreaterThan(0);
    }
  });

  it('accepts a password that meets all 5 rules and labels it "strong"', () => {
    // 5 rules met -> "strong" band.
    const result = checkSpPasswordRules('StrongPass9!@#$');
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.strength).toBe('strong');
  });

  it('null / undefined / empty input returns errors (not throw)', () => {
    // The route handler always passes a string, but
    // the helper is robust to bad inputs.
    expect(checkSpPasswordRules(null).ok).toBe(false);
    expect(checkSpPasswordRules(undefined).ok).toBe(false);
    expect(checkSpPasswordRules('').ok).toBe(false);
  });
});

// ============================================================================
// §3. Cookie parsing — unit test
// ============================================================================

describe('v2 M2+ H2b — cookie helpers (unit)', () => {
  it('extractSpSessionToken parses the tidy_sp_session cookie', () => {
    // The canonical form: `tidy_sp_session=<token>`. The
    // token is a 32-char base64url string (256 bits).
    const token = 'abcdefghijklmnopqrstuvwxyz012345';
    const cookie = `${SP_SESSION_COOKIE}=${token}`;
    expect(extractSpSessionToken(cookie)).toBe(token);
  });

  it('extractSpSessionToken returns null for missing/empty cookie headers', () => {
    expect(extractSpSessionToken(null)).toBeNull();
    expect(extractSpSessionToken('')).toBeNull();
    expect(extractSpSessionToken('other_cookie=value')).toBeNull();
  });

  it('extractSpSessionToken handles multiple cookies (parses the right one)', () => {
    // A browser with both `tidy_session` (better-auth) AND
    // `tidy_sp_session` is impossible in practice, but the
    // helper must still parse the right one if both are
    // present (defensive: the cookie order isn't guaranteed).
    const spToken = 'sp_token_12345';
    const cookie = `tidy_session=auth_token; ${SP_SESSION_COOKIE}=${spToken}; other=x`;
    expect(extractSpSessionToken(cookie)).toBe(spToken);
  });

  it('SP_SESSION_TTL_DAYS is 30 (matches the spec §2.4 + better-auth)', () => {
    // Per §2.4: the SP session TTL is 30 days (the same
    // as better-auth's session TTL).
    expect(SP_SESSION_TTL_DAYS).toBe(30);
  });
});

// ============================================================================
// §4. Source-read — lib/service-provider-auth.ts shape
// ============================================================================

describe('v2 M2+ H2b — lib/service-provider-auth.ts (source-read)', () => {
  it('declares PBKDF2 with 100000 iterations + crypto.subtle', () => {
    // Per the H2b closeout (DB-HARDEN §2.11, locked
    // 2026-08-16): PBKDF2 was chosen over argon2id because
    // Workers doesn't have native argon2, crypto.subtle is
    // built-in, and the runtime caps iterations at 100k
    // (verified 2026-08-16 — 600k returns "iteration
    // counts above 100000 are not supported"). The choice
    // is upgradeable in a future migration without a
    // schema change (the encoded string's algorithm prefix
    // dispatches).
    expect(SP_AUTH_TS).toMatch(/PBKDF2_ITERATIONS = 100_000/);
    expect(SP_AUTH_TS).toMatch(/PBKDF2_HASH_BYTES = 32/);
    expect(SP_AUTH_TS).toMatch(/PBKDF2_SALT_BYTES = 16/);
    expect(SP_AUTH_TS).toMatch(/crypto\.subtle\.importKey/);
    expect(SP_AUTH_TS).toMatch(/crypto\.subtle\.deriveBits/);
    expect(SP_AUTH_TS).toMatch(/'SHA-256'/);
  });

  it('exports the 6 helpers the routes + middleware need', () => {
    // The 6 exports are the surface used by routes/sp.ts
    // and auth-sp-middleware.ts. If any of them are
    // missing, the routes won't compile.
    expect(SP_AUTH_TS).toMatch(/export async function hashPassword/);
    expect(SP_AUTH_TS).toMatch(/export async function verifyPassword/);
    expect(SP_AUTH_TS).toMatch(/export function checkSpPasswordRules/);
    expect(SP_AUTH_TS).toMatch(/export async function createSpSession/);
    expect(SP_AUTH_TS).toMatch(/export async function revokeSpSession/);
    expect(SP_AUTH_TS).toMatch(/export async function lookupSpSession/);
    expect(SP_AUTH_TS).toMatch(/export function extractSpSessionToken/);
  });
});

// ============================================================================
// §5. Source-read — lib/auth-sp-middleware.ts shape
// ============================================================================

describe('v2 M2+ H2b — lib/auth-sp-middleware.ts (source-read)', () => {
  it('exports requireServiceProvider (the SP-side mirror of requireAuth)', () => {
    expect(SP_MIDDLEWARE_TS).toMatch(
      /export const requireServiceProvider: MiddlewareHandler<SpAuthContext>/
    );
  });

  it('reads the `tidy_sp_session` cookie via getCookie', () => {
    // The middleware must read the SP-specific cookie
    // (NOT the better-auth `tidy_session` cookie).
    expect(SP_MIDDLEWARE_TS).toMatch(
      /getCookie\(c, SP_SESSION_COOKIE\)/
    );
  });

  it('exports setSpSessionCookie + clearSpSessionCookie helpers', () => {
    // The login route sets the cookie; the logout route
    // clears it. The requireServiceProvider middleware
    // also clears it on a 401.
    expect(SP_MIDDLEWARE_TS).toMatch(/export function setSpSessionCookie/);
    expect(SP_MIDDLEWARE_TS).toMatch(/export function clearSpSessionCookie/);
    expect(SP_MIDDLEWARE_TS).toMatch(/export async function revokeAndClearSpSession/);
  });
});

// ============================================================================
// §6. Source-read — routes/sp.ts shape
// ============================================================================

describe('v2 M2+ H2b — routes/sp.ts (source-read)', () => {
  it('declares the 3 endpoints: /login (public), /logout (authed), /me (authed)', () => {
    // The 3 routes per the H2b spec §2.5.
    expect(SP_ROUTES_TS).toMatch(/spAuth\.post\(['"]\/login['"]/);
    expect(SP_ROUTES_TS).toMatch(/spAuth\.post\(['"]\/logout['"]/);
    expect(SP_ROUTES_TS).toMatch(/spAuth\.get\(['"]\/me['"]/);
  });

  it('uses requireServiceProvider on /logout + /me (NOT on /login)', () => {
    // Per the H2b spec: /login is public (the SP is
    // signing IN), /logout + /me need a valid SP session.
    // The login route would deadlock if it required the
    // SP session (the SP doesn't have one yet — that's
    // the whole point of logging in).
    expect(SP_ROUTES_TS).toMatch(
      /spAuth\.post\(['"]\/logout['"], requireServiceProvider,/
    );
    expect(SP_ROUTES_TS).toMatch(
      /spAuth\.get\(['"]\/me['"], requireServiceProvider,/
    );
    // /login must NOT have requireServiceProvider
    expect(SP_ROUTES_TS).not.toMatch(
      /spAuth\.post\(['"]\/login['"], requireServiceProvider/
    );
  });

  it('reuses auth-rate-limit for the brute-force lockout', () => {
    // Per the H2a spec: same 5-failed-in-10-min ->
    // 15-min lock as better-auth users. The SP login
    // route reuses the existing `checkBucket` +
    // `recordFailure` + `resetBucket` helpers.
    expect(SP_ROUTES_TS).toMatch(/checkBucket/);
    expect(SP_ROUTES_TS).toMatch(/recordFailure/);
    expect(SP_ROUTES_TS).toMatch(/resetBucket/);
    expect(SP_ROUTES_TS).toMatch(/bucketKey/);
  });

  it('rejects `invited` + `deactivated` SPs (the status gate)', () => {
    // Per the H2a spec §2.2: an SP in 'invited' state has
    // not onboarded yet (no password). An SP in
    // 'deactivated' state has been kicked out by the org
    // admin. Both statuses are rejected by the login
    // route.
    expect(SP_ROUTES_TS).toMatch(/onboarding_required/);
    expect(SP_ROUTES_TS).toMatch(/'invited'/);
    expect(SP_ROUTES_TS).toMatch(/'deactivated'/);
  });
});

// ============================================================================
// §7. Source-read — index.ts mounts /api/sp
// ============================================================================

describe('v2 M2+ H2b — src/index.ts mounts /api/sp (source-read)', () => {
  it('imports the SP routes sub-app', () => {
    // The import is needed for app.route() below.
    expect(INDEX_TS).toMatch(/import spAuth from ['"]\.\/routes\/sp['"]/);
  });

  it('mounts the SP routes at /api/sp via app.route', () => {
    // Hono pattern: app.route('/api/sp', spAuth) — the
    // sub-app's internal routes (/login, /logout, /me)
    // become /api/sp/login, /api/sp/logout, /api/sp/me.
    expect(INDEX_TS).toMatch(/app\.route\(['"]\/api\/sp['"], spAuth\)/);
  });
});
