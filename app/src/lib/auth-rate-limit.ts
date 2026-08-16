/**
 * v2 M2+ H1a — auth rate-limit + brute-force lockout.
 *
 * Per DB-HARDEN.md §1.3 + §1.4 (locked 2026-08-15, H1a scope):
 * the rate-limit + lockout bucket store for /api/auth/* endpoints.
 * See migrations/0046_auth_rate_limits.sql for the schema.
 *
 * Policy (locked 2026-08-15):
 *   - Sign-in:  5 failed attempts in 10 min  -> 15 min lock
 *   - Sign-up:  3 attempts per IP per hour   -> 1 hour lock
 *   - Forget:   3 attempts per email per hour -> 1 hour lock
 *
 * Window semantics:
 *   The "in 10 min" / "per hour" clock starts on the FIRST attempt
 *   in a bucket. After the window expires, the next attempt resets
 *   the bucket (attempts=1, no lock). This is the standard
 *   sliding-window approach: a single timestamp per bucket marks
 *   the window start; the middleware checks `now - created_at` and
 *   resets if the window has rolled.
 *
 *   We use a fixed window (not true sliding) because D1 has no
 *   native sliding-window primitive and the policy is forgiving
 *   enough that the "edge of window" effect is negligible (an
 *   attacker can fire 5 attempts at 09:59:59 and another 5 at
 *   10:00:00 — that's 10 in 2 seconds, but the cap is per-bucket
 *   so they still hit the lock on the 6th after 10:00:00).
 *
 * Atomicity:
 *   The middleware is single-row read + single-row write per
 *   request. No transactions needed (each request is one bucket
 *   read + one bucket write; the WRITE is naturally serial because
 *   D1 serializes per-database). The pre-check + post-update are
 *   separate requests, but the LOCK is what enforces serialization
 *   on the bucket — once locked_until > now, every subsequent
 *   request short-circuits at the pre-check.
 *
 * Public API (Hono middleware hooks):
 *   - checkBucket(db, key, action)  — pre-check, returns allowed/denied
 *   - recordFailure(db, key, action) — post-handler on 4xx
 *   - resetBucket(db, key)          — post-handler on 2xx
 *
 * The middleware in routes/auth.ts wires these into the 3
 * better-auth endpoints. No other module should touch this
 * library directly.
 */
import { getDb } from '../db/client';
import { authRateLimits } from '../db/schema';
import { eq } from 'drizzle-orm';

export const RATE_LIMIT_POLICY = {
  /** Sign-in: 5 failed attempts in 10 min -> 15 min lock. */
  login: { threshold: 5, windowMs: 10 * 60 * 1000, lockMs: 15 * 60 * 1000 },
  /** Sign-up: 3 attempts per IP per hour -> 1 hour lock. */
  signup: { threshold: 3, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000 },
  /** Forget-password: 3 attempts per email per hour -> 1 hour lock. */
  forget: { threshold: 3, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000 },
  /**
   * v2 M2+ H7b (2026-08-16) — Customer magic-link request.
   * 5 requests per email per hour -> 1 hour lock. The
   * customer can always re-request from the sign-in page
   * (the bucket resets after 1 hour); the lock prevents
   * email-bombing via the magic-link endpoint.
   */
  magic_link_request: {
    threshold: 5,
    windowMs: 60 * 60 * 1000,
    lockMs: 60 * 60 * 1000,
  },
} as const;

export type RateLimitAction = keyof typeof RATE_LIMIT_POLICY;

export interface RateLimitCheck {
  allowed: boolean;
  /** Epoch ms until the lock expires. 0 if not locked. */
  retryAfterMs: number;
  /** Current attempt count (post-increment on recordFailure). */
  attempts: number;
  /** Epoch ms when the lock expires, or null. */
  lockedUntil: number | null;
}

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Build the bucket key for an action + scope.
 *   - login:  'login:<email>'
 *   - signup: 'signup:<ip>'
 *   - forget: 'forget:<email>'
 */
export function bucketKey(action: RateLimitAction, scope: string): string {
  return `${action}:${scope.toLowerCase().trim()}`;
}

/**
 * Read the bucket. Returns null if no row exists.
 */
async function readBucketRaw(
  db: ReturnType<typeof getDb>,
  key: string
): Promise<{ id: string; attempts: number; lockedUntil: number | null; createdAt: number } | null> {
  const rows = await db
    .select({
      id: authRateLimits.id,
      attempts: authRateLimits.attempts,
      lockedUntil: authRateLimits.lockedUntil,
      createdAt: authRateLimits.createdAt,
    })
    .from(authRateLimits)
    .where(eq(authRateLimits.key, key))
    .limit(1);
  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    id: r.id,
    attempts: r.attempts,
    lockedUntil: r.lockedUntil ? r.lockedUntil.getTime() : null,
    createdAt: r.createdAt.getTime(),
  };
}

/**
 * Pre-check: is this bucket allowed to proceed?
 *
 * Returns allowed=true if the bucket doesn't exist, has rolled
 * past the window, or has attempts below the threshold.
 * Returns allowed=false if locked_until > now.
 *
 * If the window has rolled (created_at + windowMs < now), the
 * bucket is reset to a fresh state (attempts=0, locked_until=null).
 * This is the "fixed window" rollover: at the edge of the window,
 * the bucket starts fresh. An attacker can theoretically fire 2x
 * the threshold across a window boundary; we accept this in
 * exchange for not having to track per-attempt timestamps.
 */
export async function checkBucket(
  db: ReturnType<typeof getDb>,
  key: string,
  action: RateLimitAction
): Promise<RateLimitCheck> {
  const policy = RATE_LIMIT_POLICY[action];
  const now = Date.now();
  const row = await readBucketRaw(db, key);

  if (!row) {
    return { allowed: true, retryAfterMs: 0, attempts: 0, lockedUntil: null };
  }

  // Window rollover: if the bucket is older than the window,
  // reset it (delete + return allowed).
  if (now - row.createdAt > policy.windowMs) {
    await db.delete(authRateLimits).where(eq(authRateLimits.key, key));
    return { allowed: true, retryAfterMs: 0, attempts: 0, lockedUntil: null };
  }

  // Currently locked? Reject.
  if (row.lockedUntil && row.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterMs: row.lockedUntil - now,
      attempts: row.attempts,
      lockedUntil: row.lockedUntil,
    };
  }

  return { allowed: true, retryAfterMs: 0, attempts: row.attempts, lockedUntil: null };
}

/**
 * Record a failed attempt. Increments attempts; locks the bucket
 * if attempts >= threshold.
 *
 * If no row exists, creates one. If the row is in a rolled window,
 * the caller should have called checkBucket first (which resets
 * the window); this function does NOT re-check the window.
 */
export async function recordFailure(
  db: ReturnType<typeof getDb>,
  key: string,
  action: RateLimitAction
): Promise<RateLimitCheck> {
  const policy = RATE_LIMIT_POLICY[action];
  const now = Date.now();
  const nowDate = new Date(now);
  const existing = await readBucketRaw(db, key);

  if (!existing) {
    // First attempt in this bucket. attempts=1 (default), no lock.
    await db.insert(authRateLimits).values({
      id: generateId(),
      key,
      attempts: 1,
      lockedUntil: null,
      createdAt: nowDate,
      updatedAt: nowDate,
    });
    return { allowed: true, retryAfterMs: 0, attempts: 1, lockedUntil: null };
  }

  const newAttempts = existing.attempts + 1;
  // Lock when we hit the threshold. attempts=5 with threshold=5
  // means the 5th failed attempt locks the bucket. The 6th attempt
  // is the first to be blocked (the pre-check catches it).
  const shouldLock = newAttempts >= policy.threshold;
  const lockedUntil = shouldLock ? now + policy.lockMs : null;

  await db
    .update(authRateLimits)
    .set({
      attempts: newAttempts,
      lockedUntil: lockedUntil ? new Date(lockedUntil) : null,
      updatedAt: nowDate,
    })
    .where(eq(authRateLimits.id, existing.id));

  if (shouldLock && lockedUntil) {
    return {
      allowed: false,
      retryAfterMs: policy.lockMs,
      attempts: newAttempts,
      lockedUntil: lockedUntil,
    };
  }

  return {
    allowed: true,
    retryAfterMs: 0,
    attempts: newAttempts,
    lockedUntil: null,
  };
}

/**
 * Reset the bucket. Called on successful sign-in / sign-up /
 * forget-password. Sets attempts=0, locked_until=null.
 */
export async function resetBucket(
  db: ReturnType<typeof getDb>,
  key: string
): Promise<void> {
  const now = new Date();
  const existing = await readBucketRaw(db, key);
  if (!existing) return;
  await db
    .update(authRateLimits)
    .set({ attempts: 0, lockedUntil: null, updatedAt: now })
    .where(eq(authRateLimits.id, existing.id));
}

/**
 * Get the client IP from the request. Uses CF-Connecting-IP
 * (Cloudflare's standard, set on every request through the
 * edge). Falls back to X-Forwarded-For for non-CF deployments
 * (local dev / staging).
 */
export function getClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp;
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]!.trim();
  return 'unknown';
}
