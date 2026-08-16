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
  // A 400 here does NOT count toward the rate-limit failure counter
  // (we return early without calling recordFailure), so a flood of
  // weak-password attempts is throttled by the IP rate-limit + the
  // Turnstile challenge but does not consume the user's "3 signups
  // per IP per hour" quota.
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

  // 6. Post-check on the response:
  //   - 2xx            -> success, reset the bucket
  //   - 4xx (not 429)  -> failed creds, recordFailure
  //   - 5xx            -> server error, do NOT count (don't lock
  //                       users out because of our bugs)
  if (response.status >= 200 && response.status < 300) {
    await resetBucket(db, key);
  } else if (response.status >= 400 && response.status < 500) {
    await recordFailure(db, key, action);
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
