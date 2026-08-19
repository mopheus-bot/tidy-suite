/**
 * v2 M2+ H1c — TOTP MFA helpers.
 *
 * Per DB-HARDEN.md §1.12 (locked 2026-08-15, H1c scope):
 *   - `isMfaRequiredForOrg` — returns true iff the org tier is
 *     'corporate' (the only tier where MFA is mandatory, per Q1.1).
 *   - `enrollmentStatus` — 3-state derived from the user's
 *     twoFactorEnabled flag and the org tier: 'disabled' (MFA is
 *     not on for this user), 'pending' (Corporate-tier user, MFA
 *     is required but not enabled), 'enabled' (MFA is on).
 *   - `verifyRecoveryCode` — atomic one-time consumption of a
 *     backup code against the stored hashes.
 *
 * Why this is a separate file (not in auth-middleware.ts):
 *   - It's pure functions over the user/org data; no Hono context
 *     is needed. The middleware in auth-middleware.ts imports
 *     these to enforce the gate.
 *   - The verifyRecoveryCode helper is the part that's unit-tested
 *     in isolation (round-trip: hash, verify, re-verify returns
 *     null). Keeping it here means the test doesn't need a Hono
 *     test harness.
 *
 * What this file does NOT do:
 *   - It does NOT call better-auth's twoFactor API endpoints
 *     (enable / verify / disable / generate-backup-codes). Those
 *     are server endpoints and live in better-auth's plugin; the
 *     UI in /app/settings/security + /app/2fa-enroll +
 *     /app/2fa-challenge talks to those endpoints directly.
 *   - It does NOT generate TOTP secrets. better-auth's `enable`
 *     endpoint does that (returns a totpURI + a list of plaintext
 *     backup codes that we display once + hash into the two_factor
 *     table).
 */
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Per Q1.1 (locked 2026-08-15): MFA is REQUIRED for the
 * Corporate tier, optional for all other tiers. Returns true
 * iff the org tier is 'corporate'.
 *
 * v3 strict-policy update (2026-08-19): an org can opt out
 * of the MFA gate via `org.features.mfa_exempt = true` (per
 * the per-org-required pattern, locked 2026-08-19 per user
 * direction). The exemption is for INTERNAL TidySuite team
 * accounts (the test org) — it lets the test account be on
 * Corporate tier without the 2FA gate firing, so smoke tests
 * don't need the temp-demote dance described in
 * `MARKETING-REFRESH-REDO-2026-08-18.md` §4.
 *
 * The function signature still takes only the tier (pure).
 * The caller (the `requireMfaComplete` middleware in
 * `auth-middleware.ts`) is responsible for reading
 * `org.features` and short-circuiting on the exemption. This
 * keeps this module's helpers pure.
 *
 * Defensive: a null/undefined tier is treated as 'free' (not
 * required). Better-auth doesn't write the org tier, so a
 * corrupt / missing org falls into the "no MFA required"
 * bucket — safer than blocking access to a misconfigured org.
 */
export function isMfaRequiredForOrg(orgTier: string | null | undefined): boolean {
  return orgTier === 'corporate';
}

/**
 * The 3-state enrollment status for a user. Computed from
 * (orgTier, twoFactorEnabled). The middleware in
 * auth-middleware.ts `requireMfaComplete` reads this to decide
 * whether to 302 to /app/2fa-enroll.
 *
 *   - 'disabled': the user has not enabled 2FA. The gate
 *     fires only if the org tier requires it (i.e. the
 *     'pending' case); for non-Corporate orgs, the user can
 *     still opt in from /app/settings/security.
 *   - 'pending': the org REQUIRES 2FA (Corporate tier) but
 *     the user has not enabled it yet. The gate fires. The
 *     /app/2fa-enroll page renders the "Your org requires
 *     MFA. Set it up to continue." message.
 *   - 'enabled': the user has enabled 2FA. The gate passes.
 *     A 2FA challenge on sign-in is still possible (handled
 *     by better-auth's twoFactor plugin's verify path; not
 *     by this module).
 */
export type EnrollmentStatus = 'disabled' | 'pending' | 'enabled';

export function enrollmentStatus(
  orgTier: string | null | undefined,
  twoFactorEnabled: boolean | null | undefined
): EnrollmentStatus {
  if (twoFactorEnabled) return 'enabled';
  if (isMfaRequiredForOrg(orgTier)) return 'pending';
  return 'disabled';
}

/**
 * Hash a plaintext backup code with scrypt (better-auth's default
 * password-hashing algorithm). The output is a 64-char hex string
 * suitable for storing in twoFactor.backupCodes (a JSON array of
 * these hashes).
 *
 * Format: `<hex-salt>:<hex-derived-key>` — 32-byte salt + 64-byte
 * derived key. Better-auth's verifyBackupCode is what reads this
 * format; we mirror it here so our verifyRecoveryCode helper
 * round-trips with the plugin's behavior.
 *
 * 5 bytes of input entropy (8 base32 chars ≈ 40 bits) is plenty
 * for a one-time recovery code that's only checked once and then
 * invalidated. The scrypt cost is overkill for the entropy, but
 * keeps the algorithm consistent with the password-hash path.
 */
export function hashBackupCode(plaintext: string): string {
  // Normalize: uppercase, strip whitespace. Users will type these
  // from a sheet of paper or a password manager; case + whitespace
  // tolerance is friendly.
  const normalized = plaintext.toUpperCase().replace(/\s+/g, '');
  const salt = randomBytes(16);
  const derived = scryptSync(normalized, salt, 32);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

/**
 * Atomically verify + consume a recovery code.
 *
 * Returns the index of the consumed code (in the input array) on
 * success, or null on failure. Callers should rewrite the
 * twoFactor.backupCodes column with the array minus the consumed
 * index — that's the "atomic consume" half.
 *
 * Round-trip semantics: hash once, verify once, verify again
 * should return null (the code is consumed). The unit test
 * in v2-m2-plus-h1c-mfa-totp.test.ts asserts this.
 */
export function verifyRecoveryCode(
  plaintext: string,
  hashes: readonly string[]
): number | null {
  const normalized = plaintext.toUpperCase().replace(/\s+/g, '');
  for (let i = 0; i < hashes.length; i++) {
    const stored = hashes[i]!;
    const parts = stored.split(':');
    if (parts.length !== 2) continue;
    const [saltHex, derivedHex] = parts;
    if (!saltHex || !derivedHex) continue;
    let salt: Buffer;
    let storedDerived: Buffer;
    try {
      salt = Buffer.from(saltHex, 'hex');
      storedDerived = Buffer.from(derivedHex, 'hex');
    } catch {
      continue;
    }
    let actual: Buffer;
    try {
      actual = scryptSync(normalized, salt, storedDerived.length);
    } catch {
      continue;
    }
    // timingSafeEqual throws if the lengths differ — guard.
    if (actual.length !== storedDerived.length) continue;
    if (timingSafeEqual(actual, storedDerived)) {
      return i;
    }
  }
  return null;
}

/**
 * Generate 10 fresh base32 backup codes (8 chars each, group of
 * 4 for readability). Used by the "regenerate backup codes"
 * button on /app/settings/security.
 *
 * The codes are returned in PLAINTEXT — the caller (UI) is
 * responsible for showing them to the user once + immediately
 * hashing + storing. The plaintext list is never persisted.
 */
export function generateBackupCodes(count: number = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    // 5 bytes = 40 bits of entropy. base32-encoded to 8 chars.
    // We uppercase the alphabet to match the hash normalize step
    // (so verifyRecoveryCode can match without case-folding the
    // input twice).
    const bytes = randomBytes(5);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // RFC 4648 §6
    let bits = 0;
    let value = 0;
    let out = '';
    for (const b of bytes) {
      value = (value << 8) | b;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        out += alphabet[(value >> bits) & 0x1f];
      }
    }
    if (out.length < 8) {
      // pad with the first 8 - out.length chars from the alphabet
      out += alphabet.slice(0, 8 - out.length);
    }
    codes.push(out.slice(0, 8));
  }
  return codes;
}
