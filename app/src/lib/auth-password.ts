/**
 * v2 M2+ H1a — password complexity rules.
 *
 * Per DB-HARDEN.md §1.5 (locked 2026-08-15, H1a scope):
 *   - min 8 characters (existing — `minPasswordLength: 8` in auth.ts)
 *   - min 1 uppercase letter
 *   - min 1 number
 *   - min 1 symbol (any non-alphanumeric ASCII)
 *
 * Why we implement our own (vs. better-auth):
 *   better-auth's emailAndPassword config supports
 *   `minPasswordLength` + `maxPasswordLength` but NOT arbitrary
 *   complexity rules. We add a pre-check in the sign-up flow
 *   (in routes/auth.ts's `handleRateLimitedAuth` for sign-up)
 *   that rejects weak passwords with a 400 before better-auth
 *   sees them.
 *
 * Why we also check on the client (in the sign-up page):
 *   Server-side is the source of truth (security). Client-side
 *   is a UX nicety — the strength meter shows real-time
 *   feedback as the user types, and the submit button stays
 *   disabled until the password meets the rules. Both checks
 *   use this single helper so the rules can't drift.
 *
 * Future (out of scope for H1a):
 *   - `haveibeenpwned` check (better-auth plugin) for
 *     breach-detection. Wired in H1c alongside MFA.
 *   - zxcvbn-style strength scoring. Today we just say
 *     "weak / fair / strong" based on rule count.
 */
export interface PasswordCheckResult {
  ok: boolean;
  /** Friendly list of unmet rules. Empty when ok=true. */
  errors: string[];
  /** Coarse strength label for the client-side strength meter. */
  strength: 'weak' | 'fair' | 'strong';
}

const SYMBOL_REGEX = /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~]/;
const UPPER_REGEX = /[A-Z]/;
const LOWER_REGEX = /[a-z]/;
const NUMBER_REGEX = /[0-9]/;

/**
 * Validate a password against the H1a complexity rules.
 *
 * @param password - the raw password (NEVER log this)
 * @param minLength - defaults to 8 (matches better-auth's minPasswordLength)
 */
export function checkPasswordComplexity(
  password: string | null | undefined,
  minLength = 8
): PasswordCheckResult {
  const errors: string[] = [];
  if (!password || typeof password !== 'string') {
    return { ok: false, errors: ['Password is required.'], strength: 'weak' };
  }
  if (password.length < minLength) {
    errors.push(`At least ${minLength} characters.`);
  }
  if (!UPPER_REGEX.test(password)) {
    errors.push('At least 1 uppercase letter.');
  }
  if (!LOWER_REGEX.test(password)) {
    errors.push('At least 1 lowercase letter.');
  }
  if (!NUMBER_REGEX.test(password)) {
    errors.push('At least 1 number.');
  }
  if (!SYMBOL_REGEX.test(password)) {
    errors.push('At least 1 symbol (!@#$%^&* etc.).');
  }

  // Coarse strength: 0-2 rules = weak, 3 = fair, 4+ = strong.
  // Counts the minLength as one of the rules.
  const ruleCount = [
    password.length >= minLength,
    UPPER_REGEX.test(password),
    LOWER_REGEX.test(password),
    NUMBER_REGEX.test(password),
    SYMBOL_REGEX.test(password),
  ].filter(Boolean).length;
  const strength: 'weak' | 'fair' | 'strong' =
    ruleCount <= 2 ? 'weak' : ruleCount === 3 ? 'fair' : 'strong';

  return { ok: errors.length === 0, errors, strength };
}
