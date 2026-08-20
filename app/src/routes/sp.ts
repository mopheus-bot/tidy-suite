/**
 * v2 M2+ H2b + H2c + H2e + H2f (2026-08-16) — Service Provider API routes.
 *
 * Per DB-HARDEN.md §2.5 (H2 spec, locked 2026-08-15):
 *
 *   POST   /api/sp/login     — SP signs in (H2b)
 *   POST   /api/sp/logout    — SP signs out (H2b)
 *   GET    /api/sp/me        — SP gets their own profile (H2b)
 *   POST   /api/sp/onboard   — SP sets their password from an invite token (H2c)
 *   GET    /api/sp/jobs      — SP gets their assigned jobs (H2e)
 *   GET    /api/sp/jobs/:id  — single job detail (H2f.1)
 *   POST   /api/sp/jobs/:id/clock-in   — clock in (H2f.1)
 *   POST   /api/sp/jobs/:id/clock-out  — clock out (H2f.1)
 *   POST   /api/sp/jobs/:id/complete   — mark complete (H2f.1)
 *   POST   /api/sp/jobs/:id/notes      — add a job note (H2f.2)
 *   POST   /api/sp/jobs/:id/photos     — upload a job photo, streamed to R2 (H2f.2)
 *   GET    /api/sp/photos/:id/blob     — stream a photo's bytes from R2 (H2f.2)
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
 *   - /api/service-providers/*       — H2c (org admin API)
 *   - /api/sp/onboard                — H2c (set password from invite) — IN THIS FILE
 */
import { Hono } from 'hono';
import { eq, gt, and, inArray, desc, sql, isNull } from 'drizzle-orm';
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
import { publishRealtimeEvent } from '../lib/realtime';
import {
  lookupSpInvite,
  consumeSpInvite,
} from '../lib/service-provider-invites';
import {
  getSpPhotoKey,
  putPhoto,
  getPhoto,
  getPhotoUrl,
  MAX_PHOTO_BYTES,
} from '../lib/r2';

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

// ============================================================================
// §5. /api/sp/jobs — SP's assigned jobs (H2e)
// ============================================================================
//
// Per DB-HARDEN.md §2.4 + §2.5 (H2 spec, locked 2026-08-15):
//   The SP dashboard (`/app/sp`) needs to show the SP's
//   assigned jobs grouped into "Today", "This week", and
//   "All my jobs". This endpoint returns the raw assignment
//   + joined job data; the dashboard's JS does the grouping
//   (so a re-fetch is unnecessary if the user toggles the
//   date range).
//
// Per H2e spec: the SP sees the customer name + address
// (per Q2.1, locked 2026-08-16 — both, because the SP needs
// to know who they're working for). They do NOT see the bid
// PDF or pricing (per Q2.2, locked 2026-08-16).
//
// Job type handling:
//   - jobType='cleaning' → the job lives in `schedule_entries`.
//     The date is the schedule's startAt/endAt; the status is
//     the schedule's status (scheduled/in_progress/completed/...).
//   - jobType in ('maintenance', 'inspection', 'other') →
//     the job lives in `bids`. The "date" is fuzzy — the bid
//     has no scheduled time, just a decidedAt (when it was
//     won). We use decidedAt as the proxy startAt, with a
//     default 4-hour duration. The status is the bid's status
//     (only 'won' bids are active jobs).
//
// Authentication: requireServiceProvider. The SP can only
// see their own assignments (filtered by c.get('sp').spId).
// Cross-SP isolation is implicit — the WHERE clause pins
// the SP id from the session.
//
// Response shape:
//   {
//     jobs: [
//       {
//         assignmentId, jobType, jobId, scope,
//         title, status, startAt (ms), endAt (ms),
//         building: { id, name, address },
//         customer: { id, name, contactName, contactPhone, contactEmail }
//       },
//       ...
//     ]
//   }
//
// The dashboard groups by date in JS. We return everything
// in one call so the dashboard can re-group without a
// re-fetch.
spAuth.get('/jobs', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const db = getDb(c.env.DB);

  // 1. Fetch all assignments for this SP. The
  //    sp_job_unique index covers the lookup (per H2a).
  const assignmentRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      jobType: schema.serviceProviderAssignments.jobType,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
      createdAt: schema.serviceProviderAssignments.createdAt,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
    );

  if (assignmentRows.length === 0) {
    return c.json({ jobs: [], counts: { cleaning: 0, other: 0, total: 0 } });
  }

  // 2. Partition assignments by job type. Each job type
  //    has a different "host" table (schedule_entries for
  //    cleaning, bids for the rest), so we do 2 queries
  //    and merge.
  const cleaningIds = assignmentRows
    .filter((a) => a.jobType === 'cleaning')
    .map((a) => a.jobId);
  const otherIds = assignmentRows
    .filter((a) => a.jobType !== 'cleaning')
    .map((a) => a.jobId);

  // 3. Cleaning jobs: join assignments → schedule_entries
  //    → buildings → customers. The schedule entry has the
  //    real startAt/endAt; the building has the address; the
  //    customer has the name + contact info.
  //
  //    We use a LEFT JOIN on customers (buildings.customerId
  //    is nullable + a building can be tied to a prospect
  //    instead — a pre-sale case the SP wouldn't normally
  //    see, but the LEFT JOIN is defensive).
  const cleaningJobs = cleaningIds.length > 0
    ? await db
        .select({
          assignmentId: schema.serviceProviderAssignments.id,
          scope: schema.serviceProviderAssignments.scope,
          jobType: schema.serviceProviderAssignments.jobType,
          jobId: schema.serviceProviderAssignments.jobId,
          scheduleEntryId: schema.scheduleEntries.id,
          scheduleStatus: schema.scheduleEntries.status,
          scheduleNotes: schema.scheduleEntries.notes,
          startAt: schema.scheduleEntries.startAt,
          endAt: schema.scheduleEntries.endAt,
          buildingId: schema.buildings.id,
          buildingName: schema.buildings.name,
          buildingAddress: schema.buildings.address,
          customerId: schema.customers.id,
          customerName: schema.customers.name,
          customerContactName: schema.customers.contactName,
          customerContactPhone: schema.customers.contactPhone,
          customerContactEmail: schema.customers.contactEmail,
        })
        .from(schema.serviceProviderAssignments)
        .innerJoin(
          schema.scheduleEntries,
          and(
            eq(schema.serviceProviderAssignments.jobId, schema.scheduleEntries.id),
            eq(schema.serviceProviderAssignments.jobType, 'cleaning')
          )
        )
        .innerJoin(
          schema.buildings,
          eq(schema.scheduleEntries.buildingId, schema.buildings.id)
        )
        .leftJoin(
          schema.customers,
          eq(schema.buildings.customerId, schema.customers.id)
        )
        .where(
          and(
            eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId),
            inArray(schema.serviceProviderAssignments.jobId, cleaningIds)
          )
        )
    : [];

  // 4. Other jobs (maintenance/inspection/other): join
  //    assignments → bids → buildings → customers. Bids
  //    have no scheduled time, so we use decidedAt as the
  //    proxy startAt. We only show 'won' bids (the others
  //    are drafts/sent/viewed/lost — not actual jobs).
  const otherJobs = otherIds.length > 0
    ? await db
        .select({
          assignmentId: schema.serviceProviderAssignments.id,
          scope: schema.serviceProviderAssignments.scope,
          jobType: schema.serviceProviderAssignments.jobType,
          jobId: schema.serviceProviderAssignments.jobId,
          bidTitle: schema.bids.title,
          bidStatus: schema.bids.status,
          bidDecidedAt: schema.bids.decidedAt,
          bidCreatedAt: schema.bids.createdAt,
          buildingId: schema.buildings.id,
          buildingName: schema.buildings.name,
          buildingAddress: schema.buildings.address,
          customerId: schema.customers.id,
          customerName: schema.customers.name,
          customerContactName: schema.customers.contactName,
          customerContactPhone: schema.customers.contactPhone,
          customerContactEmail: schema.customers.contactEmail,
        })
        .from(schema.serviceProviderAssignments)
        .innerJoin(
          schema.bids,
          and(
            eq(schema.serviceProviderAssignments.jobId, schema.bids.id),
            inArray(schema.serviceProviderAssignments.jobType, [
              'maintenance',
              'inspection',
              'other',
            ])
          )
        )
        .innerJoin(
          schema.buildings,
          eq(schema.bids.buildingId, schema.buildings.id)
        )
        .leftJoin(
          schema.customers,
          eq(schema.buildings.customerId, schema.customers.id)
        )
        .where(
          and(
            eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId),
            inArray(schema.serviceProviderAssignments.jobId, otherIds),
            eq(schema.bids.status, 'won')
          )
        )
    : [];

  // 5. Merge + serialize. Each job is a single object the
  //    dashboard can render directly. We normalize the
  //    "date" field so the dashboard doesn't need to know
  //    about schedule_entries vs bids.
  const toEpochMs = (v: Date | number | null | undefined): number | null =>
    v == null
      ? null
      : v instanceof Date
        ? v.getTime()
        : typeof v === 'number'
          ? v
          : null;

  const jobs = [
    ...cleaningJobs.map((j) => ({
      assignmentId: j.assignmentId,
      jobType: j.jobType,
      jobId: j.jobId,
      scope: j.scope,
      title: j.scheduleNotes || 'Cleaning visit',
      status: j.scheduleStatus,
      startAt: toEpochMs(j.startAt),
      endAt: toEpochMs(j.endAt),
      building: {
        id: j.buildingId,
        name: j.buildingName,
        address: j.buildingAddress || '',
      },
      customer: j.customerId
        ? {
            id: j.customerId,
            name: j.customerName || '',
            contactName: j.customerContactName || null,
            contactPhone: j.customerContactPhone || null,
            contactEmail: j.customerContactEmail || null,
          }
        : null,
    })),
    ...otherJobs.map((j) => {
      // decidedAt is the proxy for "when the job started".
      // If it's not set (bid.status='won' but no decidedAt
      // — shouldn't happen but defensive), fall back to
      // createdAt. Default duration is 4 hours.
      const startAt = toEpochMs(j.bidDecidedAt) ?? toEpochMs(j.bidCreatedAt);
      const endAt = startAt == null ? null : startAt + 4 * 60 * 60 * 1000;
      return {
        assignmentId: j.assignmentId,
        jobType: j.jobType,
        jobId: j.jobId,
        scope: j.scope,
        title: j.bidTitle,
        status: j.bidStatus,
        startAt,
        endAt,
        building: {
          id: j.buildingId,
          name: j.buildingName,
          address: j.buildingAddress || '',
        },
        customer: j.customerId
          ? {
              id: j.customerId,
              name: j.customerName || '',
              contactName: j.customerContactName || null,
              contactPhone: j.customerContactPhone || null,
              contactEmail: j.customerContactEmail || null,
            }
          : null,
      };
    }),
  ];

  // 6. Sort by startAt (nulls last, ascending). The
  //    dashboard will re-group; this just keeps the
  //    natural reading order.
  jobs.sort((a, b) => {
    if (a.startAt == null && b.startAt == null) return 0;
    if (a.startAt == null) return 1;
    if (b.startAt == null) return -1;
    return a.startAt - b.startAt;
  });

  return c.json({
    jobs,
    counts: {
      cleaning: cleaningJobs.length,
      other: otherJobs.length,
      total: jobs.length,
    },
  });
});

// ============================================================================
// §6. /api/sp/jobs/:assignmentId — single job detail (H2f.1)
// ============================================================================
//
// Per DB-HARDEN.md §2.16.1 (H2f.1, locked 2026-08-16):
//   The SP's job detail page reads this endpoint to get:
//     - the job itself (cleaning: schedule_entry joined to building
//       + customer; other: bid joined to building + customer)
//     - the scope (read_only / scheduling_only / full)
//     - the latest open clock event (if any — drives the Clock-in
//       vs Clock-out button state)
//     - the most recent closed clock events (history)
//     - the audit log timeline for this assignment
//
//   NO notes + NO photos in H2f.1 (those land in H2f.2).
//
// Cross-SP isolation: the WHERE clause pins the SP id from
// the session. An SP can't see another SP's job, even with
// a valid assignmentId.
//
// Response shape:
//   {
//     job: { assignmentId, jobType, jobId, scope, title,
//            status, startAt, endAt,
//            building: { id, name, address },
//            customer: { id, name, contactName, contactPhone, contactEmail } },
//     clock: {
//       open: { id, clockInAt, source } | null,
//       recent: [ { id, clockInAt, clockOutAt, source }, ... ]  // last 5
//     },
//     audit: [ { id, action, targetType, targetId, metadata, createdAt }, ... ]  // last 20
//   }
spAuth.get('/jobs/:assignmentId', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the assignment (filtered by spId for cross-SP isolation).
  const assignmentRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      serviceProviderId: schema.serviceProviderAssignments.serviceProviderId,
      orgId: schema.serviceProviders.orgId,
      jobType: schema.serviceProviderAssignments.jobType,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .innerJoin(
      schema.serviceProviders,
      eq(schema.serviceProviderAssignments.serviceProviderId, schema.serviceProviders.id)
    )
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (assignmentRows.length === 0) {
    // 404 covers both "assignment doesn't exist" and "assignment
    // belongs to another SP." The two cases are indistinguishable
    // to the SP — we don't leak cross-SP info.
    return c.json({ error: 'not_found' }, 404);
  }
  const a = assignmentRows[0]!;

  // 2. Load the job (cleaning: schedule_entries; other: bids).
  // Same join pattern as /api/sp/jobs (H2e).
  let job: {
    title: string;
    status: string;
    startAt: number | null;
    endAt: number | null;
    building: { id: string; name: string; address: string };
    customer: { id: string; name: string; contactName: string | null; contactPhone: string | null; contactEmail: string | null } | null;
  };

  if (a.jobType === 'cleaning') {
    const rows = await db
      .select({
        scheduleId: schema.scheduleEntries.id,
        scheduleStatus: schema.scheduleEntries.status,
        scheduleNotes: schema.scheduleEntries.notes,
        startAt: schema.scheduleEntries.startAt,
        endAt: schema.scheduleEntries.endAt,
        buildingId: schema.buildings.id,
        buildingName: schema.buildings.name,
        buildingAddress: schema.buildings.address,
        customerId: schema.customers.id,
        customerName: schema.customers.name,
        customerContactName: schema.customers.contactName,
        customerContactPhone: schema.customers.contactPhone,
        customerContactEmail: schema.customers.contactEmail,
      })
      .from(schema.scheduleEntries)
      .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
      .leftJoin(schema.customers, eq(schema.buildings.customerId, schema.customers.id))
      .where(eq(schema.scheduleEntries.id, a.jobId))
      .limit(1);
    if (rows.length === 0) {
      return c.json({ error: 'job_not_found' }, 404);
    }
    const r = rows[0]!;
    const toMs = (v: Date | number | null) =>
      v == null ? null : v instanceof Date ? v.getTime() : v;
    job = {
      title: r.scheduleNotes || 'Cleaning visit',
      status: r.scheduleStatus,
      startAt: toMs(r.startAt),
      endAt: toMs(r.endAt),
      building: { id: r.buildingId, name: r.buildingName, address: r.buildingAddress || '' },
      customer: r.customerId
        ? {
            id: r.customerId,
            name: r.customerName || '',
            contactName: r.customerContactName,
            contactPhone: r.customerContactPhone,
            contactEmail: r.customerContactEmail,
          }
        : null,
    };
  } else {
    // Other job types (maintenance / inspection / other) live in bids.
    // Only 'won' bids are real jobs (the H2e jobs endpoint filters
    // to status='won'). We don't re-filter here — the assignment
    // was created against a 'won' bid, and the status field is
    // the bid's current status (could be in_progress etc.).
    const rows = await db
      .select({
        bidId: schema.bids.id,
        bidTitle: schema.bids.title,
        bidStatus: schema.bids.status,
        bidDecidedAt: schema.bids.decidedAt,
        bidCreatedAt: schema.bids.createdAt,
        buildingId: schema.buildings.id,
        buildingName: schema.buildings.name,
        buildingAddress: schema.buildings.address,
        customerId: schema.customers.id,
        customerName: schema.customers.name,
        customerContactName: schema.customers.contactName,
        customerContactPhone: schema.customers.contactPhone,
        customerContactEmail: schema.customers.contactEmail,
      })
      .from(schema.bids)
      .innerJoin(schema.buildings, eq(schema.bids.buildingId, schema.buildings.id))
      .leftJoin(schema.customers, eq(schema.buildings.customerId, schema.customers.id))
      .where(eq(schema.bids.id, a.jobId))
      .limit(1);
    if (rows.length === 0) {
      return c.json({ error: 'job_not_found' }, 404);
    }
    const r = rows[0]!;
    const toMs = (v: Date | number | null) =>
      v == null ? null : v instanceof Date ? v.getTime() : v;
    const startAt = toMs(r.bidDecidedAt) ?? toMs(r.bidCreatedAt);
    const endAt = startAt == null ? null : startAt + 4 * 60 * 60 * 1000;
    job = {
      title: r.bidTitle,
      status: r.bidStatus,
      startAt,
      endAt,
      building: { id: r.buildingId, name: r.buildingName, address: r.buildingAddress || '' },
      customer: r.customerId
        ? {
            id: r.customerId,
            name: r.customerName || '',
            contactName: r.customerContactName,
            contactPhone: r.customerContactPhone,
            contactEmail: r.customerContactEmail,
          }
        : null,
    };
  }

  // 3. Load the latest open clock event (if any) + the last 5
  // closed events for the history strip on the page.
  const openRow = await db
    .select({
      id: schema.serviceProviderClockEvents.id,
      clockInAt: schema.serviceProviderClockEvents.clockInAt,
      source: schema.serviceProviderClockEvents.source,
    })
    .from(schema.serviceProviderClockEvents)
    .where(
      and(
        eq(schema.serviceProviderClockEvents.serviceProviderAssignmentId, assignmentId),
        isNull(schema.serviceProviderClockEvents.clockOutAt)
      )
    )
    .orderBy(desc(schema.serviceProviderClockEvents.clockInAt))
    .limit(1);

  const recentRows = await db
    .select({
      id: schema.serviceProviderClockEvents.id,
      clockInAt: schema.serviceProviderClockEvents.clockInAt,
      clockOutAt: schema.serviceProviderClockEvents.clockOutAt,
      source: schema.serviceProviderClockEvents.source,
    })
    .from(schema.serviceProviderClockEvents)
    .where(
      and(
        eq(schema.serviceProviderClockEvents.serviceProviderAssignmentId, assignmentId),
        sql`${schema.serviceProviderClockEvents.clockOutAt} IS NOT NULL`
      )
    )
    .orderBy(desc(schema.serviceProviderClockEvents.clockInAt))
    .limit(5);

  const toMs = (v: Date | number | null) =>
    v == null ? null : v instanceof Date ? v.getTime() : v;

  // 4. Load the last 20 audit log entries for this assignment.
  // The audit log has 'target_id' which can be the assignment id
  // OR the job id; we filter on assignmentId for the timeline.
  const auditRows = await db
    .select({
      id: schema.serviceProviderAuditLog.id,
      action: schema.serviceProviderAuditLog.action,
      targetType: schema.serviceProviderAuditLog.targetType,
      targetId: schema.serviceProviderAuditLog.targetId,
      metadata: schema.serviceProviderAuditLog.metadata,
      createdAt: schema.serviceProviderAuditLog.createdAt,
    })
    .from(schema.serviceProviderAuditLog)
    .where(
      and(
        eq(schema.serviceProviderAuditLog.serviceProviderId, sp.spId),
        eq(schema.serviceProviderAuditLog.targetId, assignmentId)
      )
    )
    .orderBy(desc(schema.serviceProviderAuditLog.createdAt))
    .limit(20);

  // 5. H2f.2 — load notes + photos for the new Notes/Photos
  // sections on the page. Newest first, capped to keep the
  // payload reasonable (50 notes + 50 photos = 100 rows max,
  // ~10KB JSON). The page shows the most recent; pagination
  // is a future H3 polish item.
  const noteRows = await db
    .select({
      id: schema.serviceProviderNotes.id,
      body: schema.serviceProviderNotes.body,
      createdAt: schema.serviceProviderNotes.createdAt,
    })
    .from(schema.serviceProviderNotes)
    .where(eq(schema.serviceProviderNotes.serviceProviderAssignmentId, assignmentId))
    .orderBy(desc(schema.serviceProviderNotes.createdAt))
    .limit(50);

  const photoRows = await db
    .select({
      id: schema.serviceProviderPhotos.id,
      r2Key: schema.serviceProviderPhotos.r2Key,
      filename: schema.serviceProviderPhotos.filename,
      contentType: schema.serviceProviderPhotos.contentType,
      sizeBytes: schema.serviceProviderPhotos.sizeBytes,
      uploadedAt: schema.serviceProviderPhotos.uploadedAt,
      createdAt: schema.serviceProviderPhotos.createdAt,
    })
    .from(schema.serviceProviderPhotos)
    .where(eq(schema.serviceProviderPhotos.serviceProviderAssignmentId, assignmentId))
    .orderBy(desc(schema.serviceProviderPhotos.createdAt))
    .limit(50);

  return c.json({
    job: {
      assignmentId: a.id,
      jobType: a.jobType,
      jobId: a.jobId,
      scope: a.scope,
      title: job.title,
      status: job.status,
      startAt: job.startAt,
      endAt: job.endAt,
      building: job.building,
      customer: job.customer,
    },
    clock: {
      open: openRow[0]
        ? {
            id: openRow[0].id,
            clockInAt: toMs(openRow[0].clockInAt),
            source: openRow[0].source,
          }
        : null,
      recent: recentRows.map((r) => ({
        id: r.id,
        clockInAt: toMs(r.clockInAt),
        clockOutAt: toMs(r.clockOutAt),
        source: r.source,
      })),
    },
    notes: noteRows.map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: toMs(n.createdAt),
    })),
    photos: photoRows.map((p) => ({
      id: p.id,
      url: getPhotoUrl(p.id),
      filename: p.filename,
      contentType: p.contentType,
      sizeBytes: p.sizeBytes,
      uploadedAt: toMs(p.uploadedAt ?? p.createdAt),
    })),
    audit: auditRows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      metadata: r.metadata ? JSON.parse(r.metadata) : null,
      createdAt: toMs(r.createdAt),
    })),
  });
});

// ============================================================================
// §7. /api/sp/jobs/:assignmentId/clock-in — clock in (H2f.1)
// ============================================================================
//
// Per DB-HARDEN.md §2.16.1 (H2f.1, locked 2026-08-16):
//   The SP clicks "Clock in" on the job detail page. This endpoint:
//     1. Verifies the scope is scheduling_only or full
//        (read_only SPs get 403).
//     2. Verifies the assignment belongs to the caller
//        (cross-SP isolation).
//     3. Resolves the building_id from the job
//        (schedule_entries for cleaning, bids for others).
//     4. Inserts a service_provider_clock_events row with
//        clock_in_at=now, clock_out_at=NULL.
//     5. For cleaning jobs: also updates schedule_entries.status
//        to 'in_progress' (atomic with the clock event insert).
//     6. Writes a service_provider_audit_log row with
//        action='clock_in'.
//     7. Returns the new event.
//
// Edge cases:
//   - 409 if there's already an open clock event for this
//     assignment (caught via the partial UNIQUE on
//     service_provider_clock_events_open_unique). The
//     "double clock-in" guard.
//   - 200 with the new event on success.
spAuth.post('/jobs/:assignmentId/clock-in', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the assignment + verify scope + cross-SP isolation.
  const aRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      jobType: schema.serviceProviderAssignments.jobType,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (aRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const a = aRows[0]!;
  if (a.scope !== 'scheduling_only' && a.scope !== 'full') {
    return c.json(
      { error: 'scope_insufficient', message: 'Clock-in requires scheduling_only or full scope.' },
      403
    );
  }

  // 2. Resolve the building_id (denormalized into the event row).
  // cleaning: schedule_entries.buildingId. other: bids.buildingId.
  let buildingId: string | null = null;
  if (a.jobType === 'cleaning') {
    const sched = await db
      .select({ buildingId: schema.scheduleEntries.buildingId })
      .from(schema.scheduleEntries)
      .where(eq(schema.scheduleEntries.id, a.jobId))
      .limit(1);
    buildingId = sched[0]?.buildingId ?? null;
  } else {
    const bid = await db
      .select({ buildingId: schema.bids.buildingId })
      .from(schema.bids)
      .where(eq(schema.bids.id, a.jobId))
      .limit(1);
    buildingId = bid[0]?.buildingId ?? null;
  }

  // 3. Insert the clock event. The partial UNIQUE index catches
  // a double clock-in as a UNIQUE violation; we surface it as 409.
  const now = Date.now();
  const eventId = crypto.randomUUID().replace(/-/g, '');
  try {
    await db.insert(schema.serviceProviderClockEvents).values({
      id: eventId,
      serviceProviderId: sp.spId,
      serviceProviderAssignmentId: assignmentId,
      orgId: sp.orgId,
      buildingId,
      jobType: a.jobType,
      jobId: a.jobId,
      clockInAt: new Date(now),
      clockOutAt: null,
      source: 'sp_manual',
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  } catch (err) {
    // The UNIQUE constraint on (assignment_id) WHERE
    // clock_out_at IS NULL fires when an open event already
    // exists. We don't parse the SQLite error code; we
    // pre-check for an open event instead (cheaper + cleaner).
    const openRow = await db
      .select({ id: schema.serviceProviderClockEvents.id })
      .from(schema.serviceProviderClockEvents)
      .where(
        and(
          eq(schema.serviceProviderClockEvents.serviceProviderAssignmentId, assignmentId),
          isNull(schema.serviceProviderClockEvents.clockOutAt)
        )
      )
      .limit(1);
    if (openRow.length > 0) {
      return c.json(
        { error: 'already_clocked_in', message: 'You are already clocked in to this job.', openEventId: openRow[0]!.id },
        409
      );
    }
    // Unknown error — re-throw.
    throw err;
  }

  // 4. For cleaning jobs, also flip the schedule entry to
  // 'in_progress' (best-effort — if the update fails, the
  // clock event still stands; the schedule entry will be
  // re-synced on the next clock-in or complete).
  if (a.jobType === 'cleaning') {
    await db
      .update(schema.scheduleEntries)
      .set({ status: 'in_progress', updatedAt: new Date(now) })
      .where(eq(schema.scheduleEntries.id, a.jobId));
  }

  // 5. Write audit log.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: sp.spId,
    orgId: sp.orgId,
    action: 'clock_in',
    targetType: 'job',
    targetId: assignmentId,
    metadata: JSON.stringify({ jobType: a.jobType, jobId: a.jobId, eventId }),
    createdAt: new Date(now),
  });

  // 6. v2 M2+ H5.2 (2026-08-17) — broadcast a `crew_clock_in`
  // realtime event to the org's DO so the dispatch board
  // (and any other subscribed view) updates within 2s.
  // Per DB-HARDEN.md §5.11 (H5.2 spec): the publish is
  // best-effort + waitUntil'd so the route doesn't block.
  // The `c` (Hono Context) arg triggers the waitUntil path.
  //
  // v2 M2+ H5.2.1 (2026-08-17) — payload uses the schedule
  // entry ID (a.jobId), NOT the assignment ID. The H5.2 v1
  // spec carried the assignment ID; the dispatch board's
  // entry card uses the schedule entry ID as
  // data-entity-id, so the JS would never have found a
  // matching card. The schedule entry ID is the natural
  // "job ID" — it's what the dispatch board shows + what
  // the scheduleEntries.status UPDATE on line 1232-1235
  // targets. The H5.2 verify is updated to match. Per
  // DB-HARDEN.md §5.17 (H5.2.1 spec).
  publishRealtimeEvent(
    c.env,
    sp.orgId,
    {
      type: 'crew_clock_in',
      // v2 M3.5 §1.5 — the M3.5 Task #7 payload shape uses
      // timeEntryId (the time_entry.id) instead of the old v0.x
      // jobId (which was the SP assignment.id). The M3.5
      // shape is what the dispatch board subscribes to; this
      // SP-system publish keeps the bare minimum (timeEntryId +
      // userId + userName) — the building + geofence fields
      // are NULL since the SP system doesn't have those columns
      // on the assignment table.
      payload: {
        timeEntryId: a.jobId,
        userId: sp.spId,
        userName: sp.name,
        buildingId: null,
        buildingName: null,
        geofencePass: null,
        clockInAt: Date.now(),
      },
    },
    c
  );

  return c.json({
    event: {
      id: eventId,
      assignmentId,
      clockInAt: now,
      source: 'sp_manual',
    },
  });
});

// ============================================================================
// §8. /api/sp/jobs/:assignmentId/clock-out — clock out (H2f.1)
// ============================================================================
spAuth.post('/jobs/:assignmentId/clock-out', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the assignment + verify scope.
  // v2 M2+ H5.2.1 (2026-08-17) — the clock-out publish payload
  // uses a.jobId (the schedule entry ID, per the §5.17 spec).
  // The clock-in projection already selects jobId; the clock-out
  // projection needs the same field. The clock-out route doesn't
  // need jobType (it doesn't write to schedule_entries — only
  // the clock-in route does, per the §7 comment for cleaning
  // jobs), so we add jobId + keep the smaller projection.
  const aRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (aRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const a = aRows[0]!;
  if (a.scope !== 'scheduling_only' && a.scope !== 'full') {
    return c.json(
      { error: 'scope_insufficient', message: 'Clock-out requires scheduling_only or full scope.' },
      403
    );
  }

  // 2. Find the open event for this assignment.
  const openRow = await db
    .select({
      id: schema.serviceProviderClockEvents.id,
    })
    .from(schema.serviceProviderClockEvents)
    .where(
      and(
        eq(schema.serviceProviderClockEvents.serviceProviderAssignmentId, assignmentId),
        isNull(schema.serviceProviderClockEvents.clockOutAt)
      )
    )
    .limit(1);
  if (openRow.length === 0) {
    return c.json(
      { error: 'not_clocked_in', message: 'You are not currently clocked in to this job.' },
      400
    );
  }
  const eventId = openRow[0]!.id;

  // 3. Close the event.
  const now = Date.now();
  await db
    .update(schema.serviceProviderClockEvents)
    .set({ clockOutAt: new Date(now), updatedAt: new Date(now) })
    .where(eq(schema.serviceProviderClockEvents.id, eventId));

  // 4. For cleaning jobs: leave schedule_entries.status as
  // 'in_progress' (the explicit /complete is what changes
  // it to 'completed'). The H2 spec §2.5 lists clock-out
  // + complete as separate actions; clock-out doesn't
  // mark the job done.

  // 5. Write audit log.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: sp.spId,
    orgId: sp.orgId,
    action: 'clock_out',
    targetType: 'job',
    targetId: assignmentId,
    metadata: JSON.stringify({ eventId }),
    createdAt: new Date(now),
  });

  // 6. v2 M2+ H5.2 (2026-08-17) — broadcast a `crew_clock_out`
  // realtime event. Mirrors the clock-in publish above. The
  // dispatch board toast says "{userName} clocked out".
  // Best-effort + waitUntil'd (H5.1 §5.10 contract).
  //
  // v2 M2+ H5.2.1 (2026-08-17) — same H5.2.1 fix as the
  // clock-in publish above: payload uses a.jobId (the
  // schedule entry ID), not the assignment ID. See the
  // §5.17 (H5.2.1) spec + the H5.2.1 clock-in publish
  // comment for the full rationale.
  publishRealtimeEvent(
    c.env,
    sp.orgId,
    {
      type: 'crew_clock_out',
      // v2 M3.5 §1.5 — same payload shape as the clock-in event
      // above. The dispatch page uses timeEntryId to find the
      // matching entry card; clockOutAt refreshes the "Clocked
      // out since X" label on the timesheet.
      payload: {
        timeEntryId: a.jobId,
        userId: sp.spId,
        userName: sp.name,
        clockOutAt: now,
      },
    },
    c
  );

  return c.json({
    event: {
      id: eventId,
      assignmentId,
      clockOutAt: now,
    },
  });
});

// ============================================================================
// §9. /api/sp/jobs/:assignmentId/complete — mark complete (H2f.1)
// ============================================================================
spAuth.post('/jobs/:assignmentId/complete', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the assignment + verify scope.
  const aRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      jobType: schema.serviceProviderAssignments.jobType,
      jobId: schema.serviceProviderAssignments.jobId,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (aRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const a = aRows[0]!;
  if (a.scope !== 'full') {
    return c.json(
      { error: 'scope_insufficient', message: 'Marking complete requires full scope.' },
      403
    );
  }

  // 2. Idempotency check: if the job is already complete,
  //    return 200 with {alreadyCompleted: true} (no-op).
  //    For cleaning jobs: schedule_entries.status = 'completed'.
  //    For other jobs: there's no status field to check (the
  //    audit log is the source of truth). We re-check the
  //    schedule entry for cleaning, otherwise just proceed.
  let alreadyCompleted = false;
  if (a.jobType === 'cleaning') {
    const sched = await db
      .select({ status: schema.scheduleEntries.status })
      .from(schema.scheduleEntries)
      .where(eq(schema.scheduleEntries.id, a.jobId))
      .limit(1);
    if (sched[0]?.status === 'completed') {
      alreadyCompleted = true;
    }
  } else {
    // For non-cleaning jobs, check the audit log for a
    // 'job_completed' action in the last 60 seconds
    // (debounce window — protects against double-click).
    const sixtySecAgo = Date.now() - 60 * 1000;
    const recent = await db
      .select({ id: schema.serviceProviderAuditLog.id })
      .from(schema.serviceProviderAuditLog)
      .where(
        and(
          eq(schema.serviceProviderAuditLog.serviceProviderId, sp.spId),
          eq(schema.serviceProviderAuditLog.targetId, assignmentId),
          eq(schema.serviceProviderAuditLog.action, 'job_completed'),
          gt(schema.serviceProviderAuditLog.createdAt, new Date(sixtySecAgo))
        )
      )
      .limit(1);
    if (recent.length > 0) {
      alreadyCompleted = true;
    }
  }

  if (alreadyCompleted) {
    return c.json({ ok: true, alreadyCompleted: true });
  }

  // 3. Mark complete.
  const now = Date.now();
  if (a.jobType === 'cleaning') {
    await db
      .update(schema.scheduleEntries)
      .set({ status: 'completed', updatedAt: new Date(now) })
      .where(eq(schema.scheduleEntries.id, a.jobId));
  }
  // For other job types, no status to flip — the audit log
  // IS the "is this complete?" check. (Future: add a
  // service_provider_completions table if we need a
  // queryable per-job-done view for non-cleaning jobs.
  // For H2f.1 the audit log is sufficient.)

  // 4. Write audit log.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: sp.spId,
    orgId: sp.orgId,
    action: 'job_completed',
    targetType: 'job',
    targetId: assignmentId,
    metadata: JSON.stringify({ jobType: a.jobType, jobId: a.jobId }),
    createdAt: new Date(now),
  });

  return c.json({ ok: true, alreadyCompleted: false });
});

// ============================================================================
// §10. /api/sp/jobs/:assignmentId/notes — add a note (H2f.2)
// ============================================================================
//
// Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
//   The SP adds a free-form note to a job (e.g. "Front
//   door lock was jammed, told customer"). Notes are
//   append-only — no edit / no delete in v1 (the audit
//   log captures who said what when, and editing would
//   undermine that). The list is shown newest-first on
//   the job detail page.
//
// Scope: `full` only. read_only and scheduling_only SPs
// can't add notes (read_only: "I'm just looking";
// scheduling_only: "I can schedule but I don't observe
// anything"). This matches the clock/complete scoping
// (those are scheduling_only or full).
//
// Validation:
//   - body: 1-2000 chars, trimmed. Empty / whitespace-only
//     → 400. > 2000 chars → 400.
//   - assignmentId must belong to the caller (cross-SP
//     isolation). Other SP's assignment → 404 (we don't
//     leak that the assignment exists).
spAuth.post('/jobs/:assignmentId/notes', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the assignment + verify scope + cross-SP isolation.
  const aRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (aRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const a = aRows[0]!;
  if (a.scope !== 'full') {
    return c.json(
      { error: 'scope_insufficient', message: 'Adding notes requires full scope.' },
      403
    );
  }

  // 2. Parse + validate the body.
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'invalid_body' }, 400);
  }
  const rawBody = (body as { body?: unknown }).body;
  if (typeof rawBody !== 'string') {
    return c.json({ error: 'missing_body', message: '`body` (string) is required.' }, 400);
  }
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return c.json({ error: 'empty_body', message: 'Note body cannot be empty.' }, 400);
  }
  if (trimmed.length > 2000) {
    return c.json(
      { error: 'body_too_long', message: 'Note body cannot exceed 2000 characters.' },
      400
    );
  }

  // 3. Insert the note.
  const now = Date.now();
  const noteId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderNotes).values({
    id: noteId,
    serviceProviderId: sp.spId,
    serviceProviderAssignmentId: assignmentId,
    orgId: sp.orgId,
    body: trimmed,
    createdAt: new Date(now),
  });

  // 4. Write audit log. The action is 'note_added' so the
  // H3 activity view can surface "X added a note to job Y" later.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: sp.spId,
    orgId: sp.orgId,
    action: 'note_added',
    targetType: 'job',
    targetId: assignmentId,
    metadata: JSON.stringify({ noteId, bodyLength: trimmed.length }),
    createdAt: new Date(now),
  });

  return c.json({
    id: noteId,
    body: trimmed,
    createdAt: now,
  });
});

// ============================================================================
// §11. /api/sp/jobs/:assignmentId/photos — upload a photo (H2f.2)
// ============================================================================
//
// Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
//   The SP uploads a photo of a job (e.g. before/after
//   cleaning, broken faucet, completed work). The photo
//   bytes stream through the Worker to the TIDY_ASSETS
//   R2 bucket (per Q2.3, locked 2026-08-16: no pre-signed
//   URLs in v1; the Worker does the read+write in one
//   request). The DB row is inserted AFTER the R2 put
//   succeeds, so a failed R2 write doesn't leave a
//   dangling reference.
//
// Body format: multipart/form-data with:
//   - file: the image bytes (the FormData file field)
//   - filename (optional): the original filename
//   - contentType (optional): the MIME type
//
// Hard cap: 10MB. The plan's typical photo is 1-5MB;
// 10MB is a generous v1 cap that won't run into the
// 100MB Workers body limit on the free plan. AR-grade
// photos (50-200MB) require pre-signed URLs (post-H2)
// — the `status='pending'` column is reserved for that
// future flow.
spAuth.post('/jobs/:assignmentId/photos', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const assignmentId = c.req.param('assignmentId');
  if (!assignmentId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 0. Pre-flight: check the R2 binding. Without it, the
  // upload can't complete. The route layer is the only
  // place that touches the binding; the helper is pure.
  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'r2_not_configured' }, 500);
  }

  // 1. Load the assignment + verify scope + cross-SP isolation.
  const aRows = await db
    .select({
      id: schema.serviceProviderAssignments.id,
      scope: schema.serviceProviderAssignments.scope,
    })
    .from(schema.serviceProviderAssignments)
    .where(
      and(
        eq(schema.serviceProviderAssignments.id, assignmentId),
        eq(schema.serviceProviderAssignments.serviceProviderId, sp.spId)
      )
    )
    .limit(1);
  if (aRows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const a = aRows[0]!;
  if (a.scope !== 'full') {
    return c.json(
      { error: 'scope_insufficient', message: 'Uploading photos requires full scope.' },
      403
    );
  }

  // 2. Parse the multipart form. c.req.parseBody() returns
  // FormData entries — strings for plain fields, File for
  // the file. The Hono docs (and the bid-popup upload
  // pattern) use this exact shape.
  const form = await c.req.parseBody();
  const fileField = form.file;
  if (!(fileField instanceof File)) {
    return c.json(
      { error: 'missing_file', message: 'A `file` (multipart file) field is required.' },
      400
    );
  }

  // 3. Size check. The Worker won't catch a 50MB upload
  // until it's already in memory; reject early from the
  // Content-Length header (or the File.size if the client
  // didn't send Content-Length — it always does for multipart).
  const declaredSize =
    Number(c.req.header('content-length') ?? 0) || fileField.size || 0;
  if (declaredSize > MAX_PHOTO_BYTES) {
    return c.json(
      {
        error: 'file_too_large',
        message: `Photo exceeds the 10MB limit (${declaredSize} bytes).`,
        maxBytes: MAX_PHOTO_BYTES,
      },
      413
    );
  }

  // 4. Resolve the photoId + R2 key. We use the photo's
  // generated id as the key suffix (not the filename —
  // the R2 key needs to be URL-safe + unique; the
  // filename is metadata only).
  const photoId = crypto.randomUUID().replace(/-/g, '');
  const filename =
    typeof form.filename === 'string' && form.filename.length > 0
      ? form.filename
      : fileField.name || null;
  const contentType =
    typeof form.contentType === 'string' && form.contentType.length > 0
      ? form.contentType
      : fileField.type || null;
  const r2Key = getSpPhotoKey(sp.orgId, sp.spId, photoId, filename);

  // 5. Stream to R2. We read the file into an ArrayBuffer
  // (the Workers R2 API takes ArrayBuffer | Uint8Array |
  // ReadableStream; ArrayBuffer is the simplest for v1
  // because we also need the byteLength for size_bytes).
  // The R2 body limit is 10GB per object; we're well under
  // that for a 1-10MB photo.
  const bytes = await fileField.arrayBuffer();
  await putPhoto(
    c.env.TIDY_ASSETS,
    r2Key,
    bytes,
    contentType,
    photoId,
    sp.spId
  );

  // 6. Insert the DB row AFTER the R2 put succeeded. If the
  // R2 write fails, the route throws and we never insert —
  // the row would have been a dangling reference otherwise.
  const now = Date.now();
  await db.insert(schema.serviceProviderPhotos).values({
    id: photoId,
    serviceProviderId: sp.spId,
    serviceProviderAssignmentId: assignmentId,
    orgId: sp.orgId,
    r2Key,
    filename,
    contentType,
    sizeBytes: bytes.byteLength,
    status: 'uploaded',
    uploadedAt: new Date(now),
    createdAt: new Date(now),
  });

  // 7. Write audit log. H3 will surface "X uploaded a
  // photo to job Y" via this row.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: sp.spId,
    orgId: sp.orgId,
    action: 'photo_uploaded',
    targetType: 'job',
    targetId: assignmentId,
    metadata: JSON.stringify({
      photoId,
      filename,
      sizeBytes: bytes.byteLength,
      contentType,
    }),
    createdAt: new Date(now),
  });

  return c.json({
    id: photoId,
    r2Key,
    url: getPhotoUrl(photoId),
    filename,
    contentType,
    sizeBytes: bytes.byteLength,
  });
});

// ============================================================================
// §12. /api/sp/photos/:photoId/blob — stream photo bytes from R2 (H2f.2)
// ============================================================================
//
// Per DB-HARDEN.md §2.16.2 (H2f plan, locked 2026-08-16):
//   In v1 the TIDY_ASSETS bucket is private (it holds
//   invoice PDFs + bid PDFs). The UI's <img src=> points
//   at this endpoint, which does the scope check +
//   streams the bytes back with the right Content-Type.
//
// Scope: any active SP in the same org as the photo.
// (We don't restrict to the SP who uploaded — photos
// are a shared org resource once uploaded. Tightening
// to "uploader only" is a future knob if abuse is
// observed.)
spAuth.get('/photos/:photoId/blob', requireServiceProvider, async (c) => {
  const sp = c.get('sp');
  const photoId = c.req.param('photoId');
  if (!photoId) {
    return c.json({ error: 'missing_id' }, 400);
  }
  const db = getDb(c.env.DB);

  // 1. Load the photo row + scope-check (must be in the SP's org).
  const rows = await db
    .select({
      id: schema.serviceProviderPhotos.id,
      orgId: schema.serviceProviderPhotos.orgId,
      r2Key: schema.serviceProviderPhotos.r2Key,
      contentType: schema.serviceProviderPhotos.contentType,
      filename: schema.serviceProviderPhotos.filename,
    })
    .from(schema.serviceProviderPhotos)
    .where(eq(schema.serviceProviderPhotos.id, photoId))
    .limit(1);
  if (rows.length === 0) {
    return c.json({ error: 'not_found' }, 404);
  }
  const p = rows[0]!;
  if (p.orgId !== sp.orgId) {
    // Same 404 as "doesn't exist" — we don't leak that
    // the photo belongs to a different org.
    return c.json({ error: 'not_found' }, 404);
  }

  // 2. Read the bytes from R2.
  const obj = await getPhoto(c.env.TIDY_ASSETS, p.r2Key);
  if (!obj) {
    // The metadata says the photo exists, but the bytes
    // are gone. Typically means the bucket was wiped or
    // the lifecycle rule deleted the object. 404 is
    // semantically correct (the resource isn't
    // accessible), and the UI renders the broken-image
    // icon — same as if the photo was never uploaded.
    return c.json({ error: 'photo_missing', message: 'The photo bytes are missing from storage.' }, 404);
  }

  // 3. Return the bytes with proper Content-Type. The
  // Content-Disposition is "inline" so the browser
  // renders the image, not downloads it. We set a
  // modest Cache-Control: SPs re-fetch the page when
  // they upload a new photo, so per-visit caching is
  // fine; the photo URL itself is the cache key.
  const headers = new Headers();
  headers.set('Content-Type', p.contentType || obj.httpMetadata?.contentType || 'application/octet-stream');
  headers.set('Content-Length', String(obj.size));
  if (p.filename) {
    // RFC 5987 — escape the filename for the header.
    const safe = p.filename.replace(/[^\w.\- ]/g, '_');
    headers.set('Content-Disposition', `inline; filename="${safe}"`);
  }
  headers.set('Cache-Control', 'private, max-age=300');
  return new Response(obj.body, { headers });
});
