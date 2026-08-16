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

export interface PasswordRule {
  /** Stable id used for the DOM data-rule attribute + tests. */
  id: 'minLength' | 'upper' | 'lower' | 'number' | 'symbol';
  /** Human-readable label for the rule list in the UI. */
  label: string;
  /** Whether the current password meets the rule. */
  met: boolean;
}

/**
 * Per-rule status for the live requirements checklist. Each rule
 * has a stable id (used for the DOM data-rule attribute), a
 * human-readable label (rendered in the UI), and a `met` flag
 * that's true when the current password satisfies the rule.
 *
 * The H1 spec says "8+ chars, 1 upper, 1 lower, 1 num, 1 sym" —
 * the rule list mirrors that exactly. The order is the order
 * shown in the UI (top to bottom).
 */
export function checkPasswordRules(
  password: string | null | undefined,
  minLength = 8
): PasswordRule[] {
  const pw = typeof password === 'string' ? password : '';
  return [
    { id: 'minLength', label: `${minLength}+ characters`, met: pw.length >= minLength },
    { id: 'upper', label: '1 uppercase letter', met: UPPER_REGEX.test(pw) },
    { id: 'lower', label: '1 lowercase letter', met: LOWER_REGEX.test(pw) },
    { id: 'number', label: '1 number', met: NUMBER_REGEX.test(pw) },
    { id: 'symbol', label: '1 symbol (!@#$%^&* etc.)', met: SYMBOL_REGEX.test(pw) },
  ];
}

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
  if (!password || typeof password !== 'string') {
    return { ok: false, errors: ['Password is required.'], strength: 'weak' };
  }
  const rules = checkPasswordRules(password, minLength);
  const errors = rules.filter((r) => !r.met).map((r) => r.label + '.');
  if (errors.length > 0) {
    // Re-format the first character to upper for friendliness.
    errors[0] = errors[0]!.charAt(0).toUpperCase() + errors[0]!.slice(1);
  }
  // Coarse strength: 0-2 rules = weak, 3 = fair, 4+ = strong.
  const metCount = rules.filter((r) => r.met).length;
  const strength: 'weak' | 'fair' | 'strong' =
    metCount <= 2 ? 'weak' : metCount === 3 ? 'fair' : 'strong';
  return { ok: errors.length === 0, errors, strength };
}
