/**
 * v2 M2+ H1b — email verification gate helpers.
 *
 * Per DB-HARDEN.md §1.5 + Q1.2 (locked 2026-08-15):
 *   - If `emailVerified` is true: no gate, full /app access.
 *   - If `emailVerified` is false AND the user was created
 *     less than 7 days ago: dismissible toast on /app pages
 *     ("Verify your email" — click → /app/verify-email).
 *   - If `emailVerified` is false AND the user was created
 *     more than 7 days ago: BLOCKING modal — the user MUST
 *     verify before any /app page renders. The modal has a
 *     "Send a new link" button (re-fires sendVerificationEmail)
 *     + a "Sign out" escape hatch.
 *
 * The 7-day window is a Q1.2 trade-off: long enough that a
 * new sign-up who clicks "I'll verify later" can use the
 * product for a week, short enough that the queue of
 * unverified accounts doesn't grow indefinitely. After 7
 * days, the operator has either verified or churned —
 * either way, blocking is the right call.
 */
export type VerificationGate =
  | { kind: 'verified' }
  | { kind: 'dismissible'; daysRemaining: number }
  | { kind: 'blocking'; daysOverdue: number };

const DISMISSIBLE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function verificationGate(
  emailVerified: boolean | null | undefined,
  createdAt: Date | number | null | undefined,
  now: Date = new Date()
): VerificationGate {
  if (emailVerified) return { kind: 'verified' };
  if (!createdAt) {
    // Defensive: a user with no createdAt is malformed data.
    // Treat as blocking (safest default — they have to verify).
    return { kind: 'blocking', daysOverdue: 0 };
  }
  const createdMs = typeof createdAt === 'number' ? createdAt : createdAt.getTime();
  const elapsed = now.getTime() - createdMs;
  if (elapsed < DISMISSIBLE_WINDOW_MS) {
    const daysRemaining = Math.ceil((DISMISSIBLE_WINDOW_MS - elapsed) / (24 * 60 * 60 * 1000));
    return { kind: 'dismissible', daysRemaining };
  }
  const daysOverdue = Math.floor((elapsed - DISMISSIBLE_WINDOW_MS) / (24 * 60 * 60 * 1000));
  return { kind: 'blocking', daysOverdue };
}

/**
 * Return true when the gate is blocking — the user must
 * verify before any /app page renders. Used by the route
 * layer to short-circuit the response with the verify modal.
 */
export function isVerificationBlocking(
  emailVerified: boolean | null | undefined,
  createdAt: Date | number | null | undefined
): boolean {
  return verificationGate(emailVerified, createdAt).kind === 'blocking';
}
