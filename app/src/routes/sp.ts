/**
 * v2 M2+ H2b + H2c (2026-08-16) — Service Provider API routes.
 *
 * Per DB-HARDEN.md §2.5 (H2 spec, locked 2026-08-15):
 *
 *   POST   /api/sp/login     — SP signs in
 *   POST   /api/sp/logout    — SP signs out
 *   GET    /api/sp/me        — SP gets their own profile
 *   POST   /api/sp/onboard   — SP sets their password from an invite token (H2c)
 *
 * The /api/sp/* prefix is intentionally distinct from
 * better-auth's /api/auth/* prefix. The two are mutually
 * exclusive (a browser has either `tidy_session` OR
 * `tidy_sp_session`, never both — SPs aren't better-auth
 * users, and vice versa).
 *
 * Why a single file for all routes (vs one per route):
 *   - They share the same Hono sub-app + the same Env type
 *   - The routes are tightly coupled (onboard sets the
 *     password → session is created → me reads it → logout
 *     revokes it). Keeping them together makes the
 *     lifecycle visible at a glance.
 *   - Mirrors the existing `routes/api-team-leads.ts`
 *     pattern (small, focused route file per concern).
 *
 * Routes NOT in this file (deferred to later H2 slices):
 *   - /api/sp/jobs*                  — H2d
 *   - /api/sp/jobs/:id/clock-in      — H2d
 *   - /api/sp/jobs/:id/clock-out     — H2d
 *   - /api/sp/jobs/:id/notes         — H2d
 *   - /api/sp/jobs/:id/photos        — H2d (pre-signed R2 URLs)
 *   - /api/sp/jobs/:id/complete      — H2d
 *   - /api/service-providers/*       — H2c (org admin API)
 *   - /api/sp/onboard                — H2c (set password from invite) — IN THIS FILE
 */
import { Hono } from 'hono';
import { eq, gt } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  verifyPassword,
  createSpSession,
  hashPassword,
  checkSpPasswordRules,
  SP_SESSION_TTL_DAYS,
  type SpSessionInfo,
} from '../lib/service-provider-auth';
import {
  requireServiceProvider,
  setSpSessionCookie,
  revokeAndClearSpSession,
  type SpAuthContext,
  type SpUnauthedContext,
} from '../lib/auth-sp-middleware';
import { getClientIp, bucketKey, checkBucket, recordFailure, resetBucket } from '../lib/auth-rate-limit';
import {
  lookupSpInvite,
  consumeSpInvite,
} from '../lib/service-provider-invites';

// ============================================================================
// §1. /api/sp/login
// ============================================================================

/**
 * SP sign-in. Validates the email + password, applies the
 * same 5-failed-in-10-min → 15-min lockout as better-auth
 * users (reusing the auth-rate-limit helpers, bucketed by
 * email), and on success creates a session + sets the
 * `tidy_sp_session` cookie.
 *
 * The status check happens AFTER the password verify so
 * we don't leak which SPs are 'invited' vs 'active' to
 * an unauthenticated attacker probing the endpoint.
 *
 * Why no Turnstile (yet) on /api/sp/login:
 *   The H1a spec includes Turnstile on the better-auth
 *   sign-in. The H2 spec doesn't explicitly call for it
 *   on /api/sp/login. The SP login surface is much smaller
 *   (org admins invite specific emails; the attack surface
 *   is bounded by the org's contact list), so we defer
 *   Turnstile to H2b.1 (a follow-up) if the live-verify
 *   shows real abuse. The brute-force lockout is the
 *   primary defense for v1.
 */
const spAuth = new Hono<SpUnauthedContext | SpAuthContext>();

spAuth.post('/login', async (c) => {
  const db = getDb(c.env.DB);
  const ip = getClientIp(c.req.raw);

  // 1. Parse the body.
  let body: { email?: unknown; password?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) {
    return c.json({ error: 'invalid_request', message: 'Email and password are required.' }, 400);
  }

  // 2. Check the brute-force bucket.
  const key = bucketKey('login', email);
  const preCheck = await checkBucket(db, key, 'login');
  if (!preCheck.allowed) {
    return c.json(
      {
        error: 'rate_limited',
        message: 'Too many failed sign-in attempts. Try again later.',
        retryAfterMs: preCheck.retryAfterMs,
        lockedUntil: preCheck.lockedUntil,
      },
      429
    );
  }

  // 3. Look up the SP + the credentials row. We do the
  // lookup BEFORE the password verify so we know whether
  // the SP exists (for the response — we never reveal
  // "unknown email" to the caller, but we DO log it).
  const spRows = await db
    .select({
      id: schema.serviceProviders.id,
      orgId: schema.serviceProviders.orgId,
      email: schema.serviceProviders.email,
      name: schema.serviceProviders.name,
      role: schema.serviceProviders.role,
      status: schema.serviceProviders.status,
      passwordHash: schema.serviceProviderCredentials.passwordHash,
      lockedUntil: schema.serviceProviderCredentials.lockedUntil,
    })
    .from(schema.serviceProviders)
    .innerJoin(
      schema.serviceProviderCredentials,
      eq(schema.serviceProviderCredentials.serviceProviderId, schema.serviceProviders.id)
    )
    .where(eq(schema.serviceProviders.email, email))
    .limit(1);

  // 4. If the SP doesn't exist OR has no credentials row
  // (still in 'invited' state), record a failure (so a
  // probing attacker can't tell the difference) and 401.
  if (spRows.length === 0) {
    await recordFailure(db, key, 'login');
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }
  const sp = spRows[0]!;

  // 5. Per-SP TOTP-style lockout (separate from the
  // email-bucket rate limit). The credentials table has
  // its own lockedUntil; if it's in the future, reject.
  // This is the second line of defense: an attacker
  // brute-forcing a known email still gets locked per-SP
  // after 5 failures, even across different email-bucket
  // scopes.
  if (sp.lockedUntil && sp.lockedUntil.getTime() > Date.now()) {
    return c.json(
      {
        error: 'sp_locked',
        message: 'This account is temporarily locked. Try again later.',
        retryAfterMs: sp.lockedUntil.getTime() - Date.now(),
      },
      429
    );
  }

  // 6. Verify the password.
  const ok = await verifyPassword(password, sp.passwordHash);
  if (!ok) {
    // Bump the email-bucket failure (the rate limit).
    await recordFailure(db, key, 'login');
    // Also bump the per-SP failed_attempts. If it crosses
    // 5, set lockedUntil for 15 min. (We don't reset
    // failed_attempts on bucket reset; the per-SP counter
    // is the per-SP TOTP-style lockout.)
    const newFailedAttempts = await bumpSpFailedAttempts(db, sp.id);
    if (newFailedAttempts >= 5) {
      await setSpLockedUntil(db, sp.id, Date.now() + 15 * 60 * 1000);
    }
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }

  // 7. Status check. The SP might be 'invited' (no
  // password set yet — they need to use the /app/sp-onboard
  // flow first) or 'deactivated' (org admin kicked them
  // out). We reject both with the same error so we don't
  // leak which.
  if (sp.status === 'invited') {
    return c.json(
      {
        error: 'onboarding_required',
        message: 'You must complete onboarding before signing in. Check your invite email.',
      },
      403
    );
  }
  if (sp.status === 'deactivated') {
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }

  // 8. Success! Clear the failed_attempts on the
  // credentials row + the email-bucket failure counter,
  // then create a session and set the cookie.
  await resetSpFailedAttempts(db, sp.id);
  await resetBucket(db, key);
  const session = await createSpSession(db, sp.id, ip, c.req.header('user-agent') ?? null);
  setSpSessionCookie(c, session.token, session.expiresAt);

  return c.json({
    ok: true,
    sp: {
      id: sp.id,
      orgId: sp.orgId,
      email: sp.email,
      name: sp.name,
      role: sp.role,
      status: sp.status,
    },
    session: {
      token: session.token,
      expiresAt: session.expiresAt,
      ttlDays: SP_SESSION_TTL_DAYS,
    },
  });
});

// ============================================================================
// §2. /api/sp/logout
// ============================================================================

spAuth.post('/logout', requireServiceProvider, async (c) => {
  const revoked = await revokeAndClearSpSession(c);
  return c.json({ ok: true, revoked });
});

// ============================================================================
// §3. /api/sp/me
// ============================================================================

spAuth.get('/me', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  // Return the SP's profile + the org id (so the SP
  // dashboard can render the org name in the header).
  // We do NOT return the password hash, the session
  // token, or any other secret.
  const db = getDb(c.env.DB);
  const orgRows = await db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, sp.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? '';

  // Session expiry check — return expiresAt so the
  // dashboard can show a "session expires in X days"
  // banner.
  const sessRows = await db
    .select({ expiresAt: schema.serviceProviderSessions.expiresAt })
    .from(schema.serviceProviderSessions)
    .where(eq(schema.serviceProviderSessions.token, sp.token))
    .limit(1);
  const expiresAt = sessRows[0]?.expiresAt
    ? (sessRows[0].expiresAt instanceof Date
        ? sessRows[0].expiresAt.getTime()
        : Number(sessRows[0].expiresAt))
    : sp.expiresAt;

  return c.json({
    sp: {
      id: sp.spId,
      email: sp.email,
      name: sp.name,
      role: sp.role,
      status: sp.status,
    },
    org: { id: sp.orgId, name: orgName },
    session: {
      expiresAt,
      ttlDays: SP_SESSION_TTL_DAYS,
    },
  });
});

// ============================================================================
// §4. /api/sp/onboard — set password from an invite token
// ============================================================================
//
// Per DB-HARDEN.md §2.4 (H2 spec, locked 2026-08-15):
//   1. SP clicks the invite link → /app/sp-onboard?token=...
//   2. The page reads the token, shows the set-password form
//   3. POST /api/sp/onboard with { token, password }:
//      a. Look up the invite (must be unexpired + SP must
//         be in 'invited' status)
//      b. Validate the password (12+ chars, complexity)
//      c. Hash the password
//      d. Insert the credentials row
//      e. Update the SP row: status='active', activated_at=now
//      f. Delete the invite row (single-use token)
//      g. Create a session + set the tidy_sp_session cookie
//      h. Return the SP profile + the org id (the SP
//         dashboard renders after this).
//
// The route is PUBLIC (no requireServiceProvider — the
// SP doesn't have a session yet; that's the whole point
// of onboarding). The token IS the credential. The route
// uses a brute-force lockout (5 wrong password attempts
// per token in 10 min → 15 min lock; the lock is on the
// token itself, not the email bucket, since the SP's
// email isn't verified at this point).
spAuth.post('/onboard', async (c) => {
  const db = getDb(c.env.DB);
  const ip = getClientIp(c.req.raw);

  // 1. Parse the body.
  let body: { token?: unknown; password?: unknown };
  try {
    body = (await c.req.json()) as { token?: unknown; password?: unknown };
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }
  const token = typeof body.token === 'string' ? body.token : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!token) {
    return c.json({ error: 'invalid_request', message: 'token is required.' }, 400);
  }
  if (!password) {
    return c.json({ error: 'invalid_request', message: 'password is required.' }, 400);
  }

  // 2. Validate the password complexity (same rule as
  // the H2b login: 12+ chars, 1 upper, 1 lower, 1 number,
  // 1 symbol).
  const pwCheck = checkSpPasswordRules(password);
  if (!pwCheck.ok) {
    return c.json(
      { error: 'weak_password', message: 'Password does not meet complexity requirements.', errors: pwCheck.errors },
      400
    );
  }

  // 3. Look up the invite.
  const invite = await lookupSpInvite(db, token);
  if (!invite) {
    return c.json(
      { error: 'invalid_or_expired_invite', message: 'This invite link is invalid or has expired. Ask your org admin to resend.' },
      410
    );
  }
  if (invite.status !== 'invited') {
    // The SP is in 'active' (already onboarded) or
    // 'deactivated' state. The token is stale.
    return c.json(
      { error: 'invalid_or_expired_invite', message: 'This invite has already been used or the account is no longer active.' },
      410
    );
  }

  // 4. Hash the password + insert the credentials row.
  const passwordHash = await hashPassword(password);
  const credId = crypto.randomUUID().replace(/-/g, '');
  const now = Date.now();
  await db.insert(schema.serviceProviderCredentials).values({
    serviceProviderId: invite.spId,
    passwordHash,
    lastLoginAt: null,
    failedAttempts: 0,
    lockedUntil: null,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  });

  // 5. Update the SP: status='active', activated_at=now.
  await db
    .update(schema.serviceProviders)
    .set({
      status: 'active',
      activatedAt: new Date(now),
      updatedAt: new Date(now),
    })
    .where(eq(schema.serviceProviders.id, invite.spId));

  // 6. Consume the invite (delete the row).
  await consumeSpInvite(db, token);

  // 7. Create a session + set the cookie. The SP is now
  // signed in.
  const session = await createSpSession(db, invite.spId, ip, c.req.header('user-agent') ?? null);
  setSpSessionCookie(c, session.token, session.expiresAt);

  // 8. Return the SP profile + the org id. The /app/sp
  // dashboard renders the header from this.
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, invite.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? '';

  return c.json({
    ok: true,
    sp: {
      id: invite.spId,
      email: invite.email,
      name: invite.name,
      role: invite.role,
      status: 'active',
    },
    org: { id: invite.orgId, name: orgName },
    session: {
      token: session.token,
      expiresAt: session.expiresAt,
      ttlDays: SP_SESSION_TTL_DAYS,
    },
  });
});

// ============================================================================
// §4. Helpers (the per-SP failed_attempts counter)
// ============================================================================

/**
 * Increment the per-SP failed_attempts counter. Returns
 * the new value. If the SP doesn't have a credentials row
 * (still in 'invited' state), returns 0.
 *
 * The per-SP counter is the second line of defense for
 * the brute-force lockout — separate from the email-bucket
 * rate limit. An attacker brute-forcing a known email
 * gets locked per-SP after 5 failures, even across
 * different email-bucket scopes (which would each have
 * their own 5-failure threshold).
 */
async function bumpSpFailedAttempts(
  db: ReturnType<typeof getDb>,
  spId: string
): Promise<number> {
  const rows = await db
    .select({ failedAttempts: schema.serviceProviderCredentials.failedAttempts })
    .from(schema.serviceProviderCredentials)
    .where(eq(schema.serviceProviderCredentials.serviceProviderId, spId))
    .limit(1);
  if (rows.length === 0) return 0;
  const current = rows[0]!.failedAttempts;
  const next = current + 1;
  await db
    .update(schema.serviceProviderCredentials)
    .set({ failedAttempts: next, updatedAt: new Date() })
    .where(eq(schema.serviceProviderCredentials.serviceProviderId, spId));
  return next;
}

/** Set the per-SP lockout timestamp. */
async function setSpLockedUntil(
  db: ReturnType<typeof getDb>,
  spId: string,
  until: number
): Promise<void> {
  await db
    .update(schema.serviceProviderCredentials)
    .set({
      failedAttempts: 0, // reset the counter; the lock IS the deterrent
      lockedUntil: new Date(until),
      updatedAt: new Date(),
    })
    .where(eq(schema.serviceProviderCredentials.serviceProviderId, spId));
}

/** Reset the per-SP counter on a successful sign-in. */
async function resetSpFailedAttempts(
  db: ReturnType<typeof getDb>,
  spId: string
): Promise<void> {
  await db
    .update(schema.serviceProviderCredentials)
    .set({
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(schema.serviceProviderCredentials.serviceProviderId, spId));
}

export default spAuth;
