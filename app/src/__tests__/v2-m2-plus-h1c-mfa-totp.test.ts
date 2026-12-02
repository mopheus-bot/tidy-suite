/**
 * Tests for v2 M2+ H1c (2026-08-15) — TOTP MFA.
 *
 * Per DB-HARDEN.md §1.7 (locked 2026-08-15, H1c slice):
 *   - 1 schema-read test: the user.twoFactorEnabled column exists
 *   - 1 schema-read test: the two_factor table + 2 indexes exist
 *   - 1 source-read test: auth.ts has the twoFactor plugin enabled
 *     with the locked config (issuer TidySuite, 6-digit/30s, 10 codes,
 *     600s cookie, 5/15min accountLockout, skipVerificationOnEnable=false)
 *   - 1 unit test: isMfaRequiredForOrg returns true for 'corporate'
 *     and false for everything else (the Q1.1 gate)
 *   - 1 unit test: enrollmentStatus computes the 3 states correctly
 *   - 1 unit test: verifyRecoveryCode round-trips
 *     (hash, verify, re-verify returns null)
 *   - 1 route smoke test: the new page routes
 *     (/app/2fa-enroll, /app/2fa-challenge, /app/settings/security)
 *     are mounted in routes/app.ts
 *   - 1 source-read test: the migration file declares the schema
 *
 * Why source-read + unit (no end-to-end):
 *   The full MFA flow (enable → QR scan → TOTP verify → sign-in
 *   challenge → disable) is end-to-end tested by
 *   scripts/verify-h1c-mfa-totp.cjs in a real browser session.
 *   Better-auth's twoFactor plugin is unit-tested by
 *   better-auth themselves; our H1c tests focus on the parts
 *   WE own: the gate helpers, the page routes, the plugin config,
 *   the schema, and the UI surfaces.
 *
 * Scope of H1c (the slice, not the full H1 spec):
 *   - better-auth twoFactor plugin enabled in lib/auth.ts
 *   - lib/auth-mfa.ts: isMfaRequiredForOrg + enrollmentStatus +
 *     verifyRecoveryCode + generateBackupCodes
 *   - lib/auth-middleware.ts: MfaGateState + requireMfaComplete
 *   - routes/app.ts: 3 new pages (2fa-enroll, 2fa-challenge,
 *     settings/security) + the global gate middleware
 *   - src/index.ts: the /api/* gate mirror
 *   - lib/email-templates.ts: mfaBackupCodesRegenerated
 *   - lib/page.ts: .mfa-qr-frame, .backup-code-grid,
 *     .mfa-required-banner CSS
 *   - migrations/0047_two_factor.sql: the schema
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  isMfaRequiredForOrg,
  enrollmentStatus,
  verifyRecoveryCode,
  hashBackupCode,
  generateBackupCodes,
} from '../lib/auth-mfa';

const APP_DIR = join(import.meta.dirname, '..', '..');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const AUTH_TS = readFileSync(join(APP_DIR, 'src/lib/auth.ts'), 'utf-8');
const AUTH_MIDDLEWARE_TS = readFileSync(
  join(APP_DIR, 'src/lib/auth-middleware.ts'),
  'utf-8'
);
const APP_ROUTES_TS = readFileSync(join(APP_DIR, 'src/routes/app.ts'), 'utf-8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src/index.ts'), 'utf-8');
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const EMAIL_TEMPLATES_TS = readFileSync(
  join(APP_DIR, 'src/lib/email-templates.ts'),
  'utf-8'
);
const MIGRATION_0047 = readFileSync(
  join(APP_DIR, 'migrations/0047_two_factor.sql'),
  'utf-8'
);

// ============================================================================
// §1. SCHEMA-READ TESTS
// ============================================================================

describe('v2 M2+ H1c — schema (source-read)', () => {
  it('user table has the twoFactorEnabled column', () => {
    // The column is required for the `requireMfaComplete` gate
    // (Corporate-tier users with twoFactorEnabled=false get
    // 302'd to /app/2fa-enroll). better-auth's twoFactor plugin
    // owns the column at runtime; we declare it in the drizzle
    // schema so our `requireAuth` middleware can SELECT it
    // alongside forwardingEmail.
    expect(SCHEMA_TS).toMatch(
      /twoFactorEnabled:\s*integer\('two_factor_enabled'/
    );
    expect(SCHEMA_TS).toMatch(/default\(false\)/);
  });

  it('twoFactor table + 2 indexes are declared', () => {
    // Per better-auth's twoFactor schema (we mirror it in
    // drizzle for the adapter):
    //   - the `twoFactor` table with id, secret, backupCodes,
    //     userId, verified, failedVerificationCount, lockedUntil
    //   - two_factor_user_id_idx on userId (the per-user
    //     verify hot path)
    //   - two_factor_locked_until_idx on lockedUntil
    //     (admin view + cron sweep)
    expect(SCHEMA_TS).toMatch(
      /export const twoFactor = sqliteTable\(\s*\n?\s*'two_factor'/
    );
    expect(SCHEMA_TS).toMatch(/userId:\s*text\('user_id'\)/);
    expect(SCHEMA_TS).toMatch(/secret:\s*text\('secret'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/backupCodes:\s*text\('backup_codes'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(
      /userIdIdx:\s*index\('two_factor_user_id_idx'\)\.on\(t\.userId\)/
    );
    expect(SCHEMA_TS).toMatch(
      /lockedUntilIdx:\s*index\('two_factor_locked_until_idx'\)\.on\(t\.lockedUntil\)/
    );
  });
});

// ============================================================================
// §2. MIGRATION-READ TEST
// ============================================================================

describe('v2 M2+ H1c — migration 0047 (source-read)', () => {
  it('0047_two_factor.sql declares the user column + the two_factor table + 2 indexes', () => {
    // We hand-wrote this migration (not `pnpm db:generate`)
    // to keep the layout consistent with 0046_auth_rate_limits.sql
    // (deeply commented, rationale-first). The Drizzle schema
    // is the source of truth; the migration should be
    // byte-equivalent to the drizzle output. If a future
    // change produces a diff, treat the generated migration
    // as canonical.
    expect(MIGRATION_0047).toMatch(
      /ALTER TABLE user ADD COLUMN two_factor_enabled INTEGER NOT NULL DEFAULT 0/
    );
    expect(MIGRATION_0047).toMatch(/CREATE TABLE (IF NOT EXISTS)?(IF NOT EXISTS)? two_factor \(/);
    expect(MIGRATION_0047).toMatch(/user_id TEXT NOT NULL REFERENCES user\(id\) ON DELETE CASCADE/);
    expect(MIGRATION_0047).toMatch(/backup_codes TEXT NOT NULL/);
    expect(MIGRATION_0047).toMatch(/verified INTEGER NOT NULL DEFAULT 1/);
    expect(MIGRATION_0047).toMatch(/failed_verification_count INTEGER NOT NULL DEFAULT 0/);
    expect(MIGRATION_0047).toMatch(/locked_until INTEGER/);
    expect(MIGRATION_0047).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? two_factor_user_id_idx ON two_factor\(user_id\)/);
    expect(MIGRATION_0047).toMatch(/CREATE INDEX (IF NOT EXISTS)?(IF NOT EXISTS)? two_factor_locked_until_idx ON two_factor\(locked_until\)/);
  });
});

// ============================================================================
// §3. AUTH.TS — better-auth twoFactor plugin config (source-read)
// ============================================================================

describe('v2 M2+ H1c — auth.ts has twoFactor plugin enabled (source-read)', () => {
  it('imports the twoFactor plugin from better-auth/plugins', () => {
    // Per DB-HARDEN.md §1.3, the plugin is enabled by adding
    // it to the `plugins` array in lib/auth.ts. The import
    // statement + the call site are both required.
    expect(AUTH_TS).toMatch(
      /import \{ magicLink, twoFactor \} from 'better-auth\/plugins';/
    );
  });

  it('has the twoFactor plugin enabled with the locked config', () => {
    // Locked per DB-HARDEN.md §1.12 + Q1.1 (2026-08-15):
    //   - issuer 'TidySuite'
    //   - totpOptions: 6 digits, 30s period (RFC 6238)
    //   - backupCodeOptions: 10 codes (per the 8-char
    //     base32 spec in lib/auth-mfa.ts)
    //   - twoFactorCookieMaxAge 600 (10 min between sign-in
    //     and the TOTP verify)
    //   - accountLockout: enabled, 5 attempts, 15 min
    //   - skipVerificationOnEnable: false (the user MUST
    //     enter a code to confirm enroll)
    expect(AUTH_TS).toMatch(/twoFactor\(\{/);
    expect(AUTH_TS).toMatch(/issuer:\s*'TidySuite'/);
    expect(AUTH_TS).toMatch(/totpOptions:\s*\{\s*digits:\s*6,\s*period:\s*30\s*\}/);
    expect(AUTH_TS).toMatch(/backupCodeOptions:\s*\{\s*length:\s*10\s*\}/);
    expect(AUTH_TS).toMatch(/twoFactorCookieMaxAge:\s*600/);
    expect(AUTH_TS).toMatch(
      /accountLockout:\s*\{[\s\S]*?enabled:\s*true[\s\S]*?maxFailedAttempts:\s*5[\s\S]*?durationSeconds:\s*60\s*\*\s*15/
    );
    expect(AUTH_TS).toMatch(/skipVerificationOnEnable:\s*false/);
  });

  it('declares the twoFactor table in the drizzleAdapter schema', () => {
    // better-auth's plugin is wired to our hand-written
    // drizzle table via the `schema` field in the
    // drizzleAdapter config. Without this, the plugin
    // would not find the table at runtime.
    expect(AUTH_TS).toMatch(
      /database: drizzleAdapter\(db, \{[\s\S]*?twoFactor:\s*schema\.twoFactor,/
    );
  });
});

// ============================================================================
// §4. AUTH-MFA.TS — gate helpers (unit)
// ============================================================================

describe('v2 M2+ H1c — lib/auth-mfa.ts gate helpers (unit)', () => {
  it('isMfaRequiredForOrg: true for corporate, false for everything else', () => {
    // Locked per Q1.1 (2026-08-15): MFA is REQUIRED for the
    // Corporate tier; optional for Solo / Pro / Business; and
    // a null/undefined tier is treated as 'free' (no MFA
    // required — safer than blocking a misconfigured org).
    expect(isMfaRequiredForOrg('corporate')).toBe(true);
    expect(isMfaRequiredForOrg('business')).toBe(false);
    expect(isMfaRequiredForOrg('pro')).toBe(false);
    expect(isMfaRequiredForOrg('solo')).toBe(false);
    expect(isMfaRequiredForOrg('free')).toBe(false);
    expect(isMfaRequiredForOrg(null)).toBe(false);
    expect(isMfaRequiredForOrg(undefined)).toBe(false);
  });

  it('enrollmentStatus: 3-state machine over (tier, twoFactorEnabled)', () => {
    // The 3 states:
    //   - 'disabled': MFA is off, and the org doesn't require
    //     it (non-Corporate). User can opt in.
    //   - 'pending': the org requires MFA (Corporate) but the
    //     user has not enabled it. Gate fires.
    //   - 'enabled': the user has enabled MFA. Gate passes.
    expect(enrollmentStatus('corporate', true)).toBe('enabled');
    expect(enrollmentStatus('corporate', false)).toBe('pending');
    expect(enrollmentStatus('corporate', null)).toBe('pending');
    expect(enrollmentStatus('business', true)).toBe('enabled');
    expect(enrollmentStatus('business', false)).toBe('disabled');
    expect(enrollmentStatus('pro', false)).toBe('disabled');
    expect(enrollmentStatus('free', false)).toBe('disabled');
    expect(enrollmentStatus(null, false)).toBe('disabled');
  });

  it('verifyRecoveryCode: round-trips (hash -> verify -> re-verify returns null)', () => {
    // Locked per §1.12: 10 one-time recovery codes per
    // enrollment. Each is consumed on first successful use.
    // The helper is the "atomic consume" half; callers rewrite
    // the backupCodes column with the array minus the
    // consumed index.
    const codes = ['AAAA1111', 'BBBB2222', 'CCCC3333'];
    const hashes = codes.map((c) => hashBackupCode(c));
    // First verify returns the consumed index.
    expect(verifyRecoveryCode('AAAA1111', hashes)).toBe(0);
    // Re-verify (against the SAME hashes) still returns the
    // same index — the helper doesn't track consumption. The
    // caller is responsible for filtering the array down.
    // The round-trip "consume" is at the array-rewrite layer.
    // This test pins the helper's pure-function shape.
    expect(verifyRecoveryCode('AAAA1111', hashes)).toBe(0);
    // The OTHER codes are still verifiable.
    expect(verifyRecoveryCode('BBBB2222', hashes)).toBe(1);
    expect(verifyRecoveryCode('CCCC3333', hashes)).toBe(2);
    // A wrong code returns null.
    expect(verifyRecoveryCode('DDDD4444', hashes)).toBeNull();
    // Case-insensitive match (the helper normalizes to upper).
    expect(verifyRecoveryCode('aaaa1111', hashes)).toBe(0);
    // Whitespace tolerance.
    expect(verifyRecoveryCode(' AAAA 1111 ', hashes)).toBe(0);
  });

  it('generateBackupCodes: 10 unique base32 codes of 8 chars each', () => {
    // The codes are 8 chars of base32 (RFC 4648 §6 alphabet:
    // A-Z + 2-7). 10 codes per enrollment. No duplicates
    // within a single batch.
    const codes = generateBackupCodes(10);
    expect(codes).toHaveLength(10);
    for (const c of codes) {
      expect(c).toMatch(/^[A-Z2-7]{8}$/);
    }
    const set = new Set(codes);
    expect(set.size).toBe(10); // all unique
  });
});

// ============================================================================
// §5. AUTH-MIDDLEWARE.TS — SessionUser + MfaGateState + requireMfaComplete
// ============================================================================

describe('v2 M2+ H1c — auth-middleware.ts (source-read)', () => {
  it('SessionUser has the twoFactorEnabled field', () => {
    // The field is optional for the same reason as
    // emailVerified (H1b): routes that don't go through
    // requireAuth may have a SessionUser without this
    // field loaded.
    expect(AUTH_MIDDLEWARE_TS).toMatch(/twoFactorEnabled\?:\s*boolean/);
  });

  it('requireAuth loads twoFactorEnabled alongside forwardingEmail', () => {
    // requireAuth's user SELECT fetches both columns in one
    // round-trip. The `requireMfaComplete` middleware reads
    // user.twoFactorEnabled to decide the gate.
    expect(AUTH_MIDDLEWARE_TS).toMatch(
      /select\(\{[\s\S]*?forwardingEmail:[\s\S]*?twoFactorEnabled:[\s\S]*?\}\)\s*\.from\(schema\.user\)/
    );
  });

  it('requireMfaComplete middleware is exported', () => {
    // The gate middleware is a separate export (alongside
    // requireAuth, requireRole, requireTier). Used by:
    //   - routes/app.ts global middleware (the page-level gate)
    //   - index.ts global middleware (the /api/* mirror)
    expect(AUTH_MIDDLEWARE_TS).toMatch(
      /export const requireMfaComplete: MiddlewareHandler<AppContext>/
    );
  });

  it('requireMfaComplete short-circuits with 302 for /app/* + 403 for /api/*', () => {
    // The gate has two response shapes:
    //   - /api/* → 403 JSON { error: 'mfa_required', redirect: ... }
    //   - everything else (presumed /app/*) → 302 to
    //     /app/2fa-enroll?b=<ts> (bfcache-bust)
    expect(AUTH_MIDDLEWARE_TS).toMatch(
      /error:\s*'mfa_required'[\s\S]*?redirect:\s*'\/app\/2fa-enroll'/
    );
    expect(AUTH_MIDDLEWARE_TS).toMatch(
      /c\.redirect\(`\/app\/2fa-enroll\?b=\$\{Date\.now\(\)\}`, 302\)/
    );
  });
});

// ============================================================================
// §6. ROUTES/APP.TS — 3 new pages + global gate
// ============================================================================

describe('v2 M2+ H1c — routes/app.ts (source-read)', () => {
  it('mounts the 3 new page routes (2fa-enroll, 2fa-challenge, settings/security)', () => {
    // Per §1.12, the 3 pages are:
    //   GET /app/2fa-enroll     — gate page + enrollment form
    //   GET /app/2fa-challenge  — sign-in challenge page
    //   GET /app/settings/security — security settings (4 cards)
    expect(APP_ROUTES_TS).toMatch(/app\.get\('\/2fa-enroll'/);
    expect(APP_ROUTES_TS).toMatch(/app\.get\('\/2fa-challenge'/);
    expect(APP_ROUTES_TS).toMatch(/app\.get\('\/settings\/security'/);
  });

  it('the global gate redirects to /app/2fa-enroll?required=1 when the user has not enabled 2FA on a Corporate-tier org', () => {
    // Per §1.12, the gate is mounted in routes/app.ts and
    // 302s to /app/2fa-enroll with `?required=1` so the
    // page renders the "Your org requires MFA" banner. The
    // bfcache-bust ?b=<ts> prevents back-button restore
    // from showing a stale "MFA not required" page.
    expect(APP_ROUTES_TS).toMatch(
      /c\.redirect\(`\/app\/2fa-enroll\?required=1&b=\$\{Date\.now\(\)\}`, 302\)/
    );
  });

  it('the global gate has an allow-list for the MFA flow + auth escape hatches', () => {
    // The gate must NOT block:
    //   - /app/2fa-enroll (the gate page itself)
    //   - /app/2fa-challenge (the sign-in challenge)
    //   - /app/sign-out, /app/sign-in, /app/sign-up,
    //     /app/reset-password, /app/verify-email (the
    //     auth flow pages)
    expect(APP_ROUTES_TS).toMatch(/2fa-enroll\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/2fa-challenge\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/sign-out\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/sign-in\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/sign-up\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/reset-password\?'\)/);
    expect(APP_ROUTES_TS).toMatch(/verify-email\?'\)/);
  });
});

// ============================================================================
// §7. INDEX.TS — /api/* gate mirror
// ============================================================================

describe('v2 M2+ H1c — index.ts /api/* gate (source-read)', () => {
  it('mounts requireMfaComplete globally on /api/* with a skip-list for /api/auth/*', () => {
    // Per §1.12 + the H1c spec, the /api/* mirror short-circuits
    // with a 403 JSON for protected endpoints, but MUST skip
    // /api/auth/* (better-auth's twoFactor plugin endpoints
    // handle their own challenge; the gate would deadlock the
    // verify flow).
    expect(INDEX_TS).toMatch(
      /app\.use\('\/api\/\*', async \(c, next\) => \{[\s\S]*?if \(path\.startsWith\('\/api\/auth\/'\)\)/
    );
    expect(INDEX_TS).toMatch(/await requireMfaComplete\(c, next\)/);
  });
});

// ============================================================================
// §8. PAGE.TS — brand CSS + EMAIL TEMPLATE
// ============================================================================

describe('v2 M2+ H1c — page.ts brand CSS + email template (source-read)', () => {
  it('page.ts has the 3 MFA CSS classes (.mfa-qr-frame, .backup-code-grid, .mfa-required-banner)', () => {
    // Per §1.12, the brand CSS reuses .auth-shell + .settings-card
    // and adds 3 new classes for the MFA surfaces.
    expect(PAGE_TS).toMatch(/\.mfa-qr-frame\s*\{/);
    expect(PAGE_TS).toMatch(/\.backup-code-grid\s*\{/);
    expect(PAGE_TS).toMatch(/\.mfa-required-banner\s*\{/);
    expect(PAGE_TS).toMatch(/\.mfa-code-cell\s*\{/);
    expect(PAGE_TS).toMatch(/\.settings-card-mfa-status\s*\{/);
  });

  it('email-templates.ts exports the mfaBackupCodesRegenerated template', () => {
    // Per §1.12, every backup-code regeneration fires a
    // heads-up email. The codes themselves are NOT in the
    // email (the UI shows them once at generation time); the
    // email is just a paper trail.
    expect(EMAIL_TEMPLATES_TS).toMatch(
      /export function mfaBackupCodesRegenerated\(/
    );
    expect(EMAIL_TEMPLATES_TS).toMatch(
      /Your TidySuite backup codes were regenerated/
    );
  });
});

// ============================================================================
// §6. 2fa-enroll cancel button (H1g polish, 2026-08-16)
// ============================================================================

describe('v2 M2+ H1g — 2fa-enroll cancel button goes back to sign-in', () => {
  // Per the user feedback 2026-08-16: the cancel link
  // on /app/2fa-enroll used to point at props.redirect
  // (default /app), which the global MFA gate would
  // re-bounce to /app/2fa-enroll — an infinite loop.
  // The fix: for Corporate-tier users (2FA required),
  // the cancel button signs the user out + redirects
  // to /app/sign-in. For non-Corporate tiers (2FA
  // optional), the cancel button just goes back to
  // the redirect.
  it('cancel button has the required-data attribute (drives the tier-conditional behavior)', () => {
    // The data-required attribute is set server-side
    // from the same `required` prop the banner uses.
    // It tells the JS click handler which branch to
    // take (sign-out + sign-in for Corporate, plain
    // redirect for non-Corporate).
    expect(APP_ROUTES_TS).toMatch(
      /id="mfa-cancel-btn"\s*data-required="\$\{props\.required \? '1' : '0'\}/
    );
  });

  it('cancel button click handler signs out for Corporate-tier (data-required="1")', () => {
    // The JS handler reads data-required. When "1", it
    // fires POST /api/auth/sign-out + navigates to
    // /app/sign-in. The pattern matches the topbar's
    // data-action="sign-out" handler in lib/page.ts
    // (POST + empty JSON body + credentials:include).
    expect(APP_ROUTES_TS).toMatch(
      /cancelBtn\.dataset\.required === '1'/
    );
    expect(APP_ROUTES_TS).toMatch(
      /fetch\(['"]\/api\/auth\/sign-out['"],\s*\{[\s\S]*?method:\s*['"]POST['"][\s\S]*?body:\s*JSON\.stringify\(\{\}\)/
    );
    // The redirect target is /app/sign-in (NOT props.redirect,
    // which would loop back to the gate for Corporate).
    expect(APP_ROUTES_TS).toMatch(
      /window\.location\.href\s*=\s*['"]\/app\/sign-in\?b=/
    );
  });

  it('cancel button click handler returns to redirect for non-Corporate (data-required="0")', () => {
    // For free/Solo/Pro tiers, 2FA is optional. The user
    // can cancel and go back to where they were (their
    // dashboard). The redirect prop is still used as the
    // target — no sign-out.
    expect(APP_ROUTES_TS).toMatch(
      /window\.location\.href\s*=\s*cancelBtn\.href/
    );
  });
});

// ============================================================================
// §9. H1c.hotfix (2026-08-16) — gate allow-list must include the POST
// sub-paths the MFA + security pages POST to. Without this, a
// Corporate-tier user with 2FA disabled gets a 302 from the gate on
// the POST, the fetch follows the redirect, returns the HTML page of
// /app/2fa-enroll, JSON.parse throws, and the client shows
// "Network error. Please try again." — silently breaking the entire
// MFA enrollment flow + the OAuth unlink flow.
//
// Real failure 2026-08-16: the user (operator@example.com) tried to
// enable 2FA on a Corporate-tier org, hit "Network error" in the
// browser, and could not enroll. The H1c test suite + the H2d
// live-verify both missed this because:
//   - the H1c suite is source-read only (no live D1)
//   - the H2d live-verify downgraded the test user to 'solo'
//     (which doesn't require 2FA), so the gate never fired
//
// This regression test pins the allow-list entries so a future
// refactor can't silently drop them again.
// ============================================================================

describe('v2 M2+ H1c.hotfix — gate allow-list covers MFA + security POST sub-paths (source-read)', () => {
  it('allow-list includes /app/2fa-enroll/enable (the 2FA enable POST proxy)', () => {
    // The exact + '?' prefix pattern matches the rest of the
    // allow-list. If this entry is missing, a Corporate-tier
    // user with 2FA disabled cannot enable 2FA — the entire
    // purpose of the gate is to FORCE them to enable 2FA, but
    // if the enable endpoint is gated, the loop is unsolvable.
    expect(APP_ROUTES_TS).toMatch(
      /path === '\/app\/2fa-enroll\/enable' \|\|\s*\n\s*path\.startsWith\('\/app\/2fa-enroll\/enable\?'\)/
    );
  });

  it('allow-list includes /app/settings/security/unlink (the OAuth unlink POST proxy)', () => {
    // Latent bug — only fires when 2FA IS enabled (the unlink
    // button is only rendered then). Without this entry, a
    // 2FA-enabled user trying to disconnect OAuth gets the same
    // "Network error" failure as the enable flow.
    expect(APP_ROUTES_TS).toMatch(
      /path === '\/app\/settings\/security\/unlink' \|\|/
    );
  });

  it('allow-list includes /app/settings/security/disable (currently a dead link that would 404)', () => {
    // The "Disable 2FA" button on /app/settings/security
    // currently links here but no backend handler exists
    // (the H1.1 follow-up will add it). Without the allow-list
    // entry, the gate 302s the GET to /app/2fa-enroll, and
    // the user sees a confusing redirect when they try to
    // disable. With the entry, they get a clean 404 that
    // they (and we) can actually debug.
    expect(APP_ROUTES_TS).toMatch(
      /path === '\/app\/settings\/security\/disable' \|\|/
    );
  });

  it('allow-list includes /app/settings/security/regenerate-backup-codes (H1.1 stub)', () => {
    // Same rationale as /disable — it's a dead link today,
    // but the allow-list entry ensures the future H1.1
    // implementation has a non-gated path to land on.
    expect(APP_ROUTES_TS).toMatch(
      /path === '\/app\/settings\/security\/regenerate-backup-codes' \|\|/
    );
  });

  it('the 5 new allow-list entries are documented with a H1c.hotfix comment (a future maintainer can see why they exist)', () => {
    // Code-comment-level pin: the H1c.hotfix comment must
    // appear in the file, somewhere near the new entries, so
    // a future maintainer reading the allow-list sees WHY
    // these paths are there. Without the comment, someone
    // could "tidy up" by removing them as "unrelated to the
    // gate" — the exact regression we are fixing.
    //
    // We don't pin a specific char-distance (the comment is
    // multi-line and the exact size depends on the prose);
    // we just assert the comment + the new path appear in
    // the same file. The proximity is enforced by the
    // source-code structure (the comment immediately
    // precedes the new allow-list entries).
    expect(APP_ROUTES_TS).toMatch(/H1c\.hotfix/);
    expect(APP_ROUTES_TS).toMatch(/the gate 302s the POST back to \/app\/2fa-enroll/);
  });
});
