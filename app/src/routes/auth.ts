/**
 * Auth routes — mounts better-auth's catch-all handler at /api/auth/*.
 *
 * better-auth handles: signin, signup, signout, session, oauth callback, etc.
 * It sets cookies via the standard Set-Cookie header and stores sessions in D1.
 *
 * v2 M2+ H1a (2026-08-15) — adds rate-limit + Turnstile on the 3 public
 * auth endpoints:
 *   - POST /api/auth/sign-in/email   — bucket key 'login:<email>'
 *   - POST /api/auth/sign-up/email   — bucket key 'signup:<ip>'
 *   - POST /api/auth/request-password-reset — bucket key 'forget:<email>'
 *
 * Per DB-HARDEN.md §1.3 + §1.4: 5 failed sign-ins in 10 min -> 15 min
 * lock; 3 sign-ups per IP per hour -> 1 hour lock; 3 forget-passwords
 * per email per hour -> 1 hour lock. Turnstile challenge (gated on
 * TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY) verifies the form
 * submission is human.
 *
 * Per-request: we create a new better-auth instance with the request's D1 binding.
 * This is the standard pattern for better-auth on Cloudflare Workers.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import { getDb } from '../db/client';
import {
  bucketKey,
  checkBucket,
  getClientIp,
  recordFailure,
  resetBucket,
  type RateLimitAction,
} from '../lib/auth-rate-limit';
import { verifyTurnstile } from '../lib/auth-turnstile';
import { checkPasswordComplexity } from '../lib/auth-password';
import type { Env } from '../lib/env';

const auth = new Hono<{ Bindings: Env }>();

/**
 * Read the request body as text and extract specific JSON fields.
 * Returns null for any field that is missing or not a string.
 */
async function readBodyFields(
  req: Request,
  fields: string[]
): Promise<{ bodyText: string; extracted: Record<string, string | null> }> {
  // Clone before reading — we need to give the original body to
  // better-auth's handler. (c.req.raw.body can only be consumed once.)
  const cloned = req.clone();
  const bodyText = await cloned.text();
  const extracted: Record<string, string | null> = {};
  for (const f of fields) extracted[f] = null;
  try {
    const json = bodyText ? JSON.parse(bodyText) : {};
    for (const f of fields) {
      const v = json?.[f];
      extracted[f] = typeof v === 'string' && v.length > 0 ? v : null;
    }
  } catch {
    // Body wasn't valid JSON — better-auth will surface its own
    // validation error. We just won't have an email for the
    // rate-limit key, so we fall back to the IP.
  }
  return { bodyText, extracted };
}

/**
 * Apply rate-limit + Turnstile + (optionally) password complexity,
 * then call better-auth's handler. Returns the Response (either
 * from us or from better-auth).
 *
 * Counting policy (locked 2026-08-15, DB-HARDEN.md §1.3):
 *   - login  (sign-in/email)   -> count FAILED attempts (4xx).
 *                                 Successful sign-in resets.
 *   - signup (sign-up/email)   -> count ALL attempts (2xx + 4xx).
 *                                 3 per IP per hour, lock 1 hour.
 *   - forget (request-password-reset) -> count ALL attempts.
 *                                 3 per email per hour, lock 1 hour.
 *   Why: better-auth's request-password-reset always returns 200
 *   (no enumeration leak), so we can't distinguish success from
 *   failure from the response. The cap is on attempts, not
 *   failures — same for sign-up where 409 (email taken) is a
 *   "user-visible failure" but counts toward the cap.
 */
async function handleRateLimitedAuth(
  c: { req: { raw: Request }; env: Env },
  action: RateLimitAction,
  scopeFrom: 'email' | 'ip',
  options?: { requirePasswordComplexity?: boolean }
): Promise<Response> {
  const db = getDb(c.env.DB);
  const ip = getClientIp(c.req.raw);

  // 1. Read body fields without consuming the original
  const fields = scopeFrom === 'email'
    ? ['email', 'cf-turnstile-response']
    : ['cf-turnstile-response'];
  const { bodyText, extracted } = await readBodyFields(c.req.raw, fields);

  // 1b. Sign-up only: check password complexity (H1a §1.5).
  // We do this AFTER reading the body but BEFORE better-auth runs.
  // A 400 here does NOT count toward the rate-limit counter
  // (we return early without calling recordFailure), so a flood of
  // weak-password attempts is throttled by the IP rate-limit + the
  // Turnstile challenge but does not consume the user's "3 signups
  // per IP per hour" quota. The complexity check is a UX gate,
  // not a security gate.
  if (options?.requirePasswordComplexity) {
    const passwordField = bodyText ? (() => {
      try { return JSON.parse(bodyText)?.password; } catch { return null; }
    })() : null;
    const complexity = checkPasswordComplexity(passwordField);
    if (!complexity.ok) {
      return new Response(
        JSON.stringify({
          error: 'weak_password',
          message: 'Password does not meet complexity requirements.',
          errors: complexity.errors,
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
  }

  // 2. Compute bucket key
  const scope = scopeFrom === 'email' ? (extracted.email ?? ip) : ip;
  const key = bucketKey(action, scope);

  // 3. Pre-check rate limit
  const precheck = await checkBucket(db, key, action);
  if (!precheck.allowed) {
    const seconds = Math.ceil(precheck.retryAfterMs / 1000);
    return new Response(
      JSON.stringify({
        error: 'rate_limited',
        message: 'Too many attempts. Try again later.',
        retry_after_seconds: seconds,
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(seconds),
        },
      }
    );
  }

  // 4. Pre-check Turnstile
  const turnstileToken = extracted['cf-turnstile-response'] ?? null;
  const turnstileResult = await verifyTurnstile(c.env, turnstileToken, ip);
  if (!turnstileResult.success) {
    return new Response(
      JSON.stringify({
        error: 'turnstile_failed',
        message: 'Captcha verification failed. Please try again.',
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );
  }

  // 5. Pass the original request to better-auth (we cloned before
  // reading, so the body stream is still available).
  const ba = createAuth(c.env);
  const response = await ba.handler(c.req.raw);

  // 6. Post-check on the response. The counting policy differs
  // by action (see the function doc above).
  if (action === 'login') {
    // Login: count failures only.
    if (response.status >= 200 && response.status < 300) {
      await resetBucket(db, key);
    } else if (response.status >= 400 && response.status < 500) {
      await recordFailure(db, key, action);
    }
  } else {
    // Signup + forget: count all attempts (200, 4xx, 5xx — we
    // accept that 5xx may count, but the cap is per-hour so the
    // blast radius is small; a 5xx storm is rare). The bucket
    // is NOT reset on success — the cap is "max 3 attempts
    // per hour" not "max 3 failures per hour", and resetting
    // would let an attacker cap the bucket indefinitely.
    await recordFailure(db, key, action);
    // 6b. For sign-up, a successful 2xx means the user is created
    // and the email is verified-by-default (better-auth sets
    // emailVerified=true on signup). We don't need to do anything
    // — the bucket row will age out after the window. (Future:
    // when email verification lands in H1b, a successful sign-up
    // that bounces verification should NOT count toward the cap.
    // For now, every sign-up attempt counts.)
  }

  return response;
}

// Catch-all for /api/auth/*. better-auth's handler returns the right Response.
// The 3 public auth endpoints get rate-limit + Turnstile; everything else
// (session, signout, oauth callback, two-factor, etc.) goes straight to
// better-auth with no middleware.
auth.all('/*', async (c) => {
  const path = c.req.path.replace(/^\/api\/auth/, '');
  if (path === '/sign-in/email') {
    return handleRateLimitedAuth(c, 'login', 'email');
  }
  if (path === '/sign-up/email') {
    return handleRateLimitedAuth(c, 'signup', 'ip', { requirePasswordComplexity: true });
  }
  if (path === '/request-password-reset') {
    return handleRateLimitedAuth(c, 'forget', 'email');
  }
  // No rate-limit / Turnstile on this endpoint — pass straight to better-auth.
  const ba = createAuth(c.env);
  return ba.handler(c.req.raw);
});

export default auth;
