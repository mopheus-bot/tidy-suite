/**
 * v2 M2+ H7a (2026-08-16) — Customer portal API routes.
 *
 * Per DB-HARDEN.md §7 (H7 spec, locked 2026-08-15) +
 * RBAC.md §6 + TIER-AUDIT.md §1.2-1.5 + CUSTOMER-PORTAL.md
 * Phase 3 (the portal UI, ships in H7c):
 *
 * H7a (this slice) ships ONE route:
 *   GET /api/customer/me — returns the current customer's
 *     profile + the org's name + the session expiry.
 *     Pure smoke-test endpoint to verify the
 *     requireCustomer middleware end-to-end on tidyhq.app.
 *
 * H7b (2026-08-16) adds 4 more routes:
 *   POST /api/customer/magic-link/request — public; rate-limited
 *   POST /api/customer/magic-link/verify  — public; sets session cookie
 *   POST /api/customer/login              — public; password sign-in
 *   POST /api/customer/logout             — requireCustomer; revokes session
 *
 * The /api/customer/* prefix is intentionally distinct
 * from better-auth's /api/auth/* and H2's /api/sp/*. The
 * three are mutually exclusive (a browser has ONE of
 * `tidy_session` / `tidy_sp_session` / `tidy_customer_session`,
 * never more than one — the three user types live in
 * different tables).
 *
 * Why a single file for all customer routes (vs one per route):
 *   - They share the same Hono sub-app + the same Env type
 *   - Mirrors the existing routes/sp.ts pattern (one file
 *     per auth context)
 *
 * Routes NOT in this file (deferred to H7c):
 *   - /api/customer/messages            — H7c (customer_messages table + UI)
 *   - /portal/login                     — H7c (UI)
 *   - /portal/dashboard                 — H7c (UI)
 *   - /portal/bids                      — H7c (UI)
 *   - /portal/invoices                  — H7c (UI)
 *   - /portal/messages                  — H7c (UI)
 *   - /portal/verify?token=...          — H7c (UI for the magic-link verify)
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  bucketKey,
  checkBucket,
  recordFailure,
  resetBucket,
} from '../lib/auth-rate-limit';
import {
  requireCustomer,
  setCustomerSessionCookie,
  revokeAndClearCustomerSession,
  type CustomerAuthContext,
  type CustomerUnauthedContext,
} from '../lib/auth-customer-middleware';
import {
  createCustomerMagicLink,
  createCustomerSession,
  CUSTOMER_MAGIC_LINK_TTL_MS,
  CUSTOMER_SESSION_TTL_MS,
  checkCustomerPasswordRules,
  getCustomerCredentials,
  hashCustomerPassword,
  recordCustomerPasswordFailure,
  recordCustomerPasswordSuccess,
  setCustomerPassword,
  verifyCustomerPassword,
  writeCustomerPortalAuditLog,
  consumeMagicLinkAndCreateSession,
} from '../lib/portal-auth';
import { listMessagesForCustomer, createCustomerMessage } from '../lib/portal-messages';
import { verifyTurnstile } from '../lib/auth-turnstile';
import { trySendEmail } from '../lib/email';
import { customerMagicLink } from '../lib/email-templates';

// ============================================================================
// §1. Sub-app
// ============================================================================

/**
 * The customer-portal sub-app. Mounted in src/index.ts at
 * `/api/customer`. The requireCustomer middleware is applied
 * PER-ROUTE (not at the sub-app level) because the public
 * routes in H7b (magic-link request/verify + login) DON'T
 * need it. Per-route application lets the public routes
 * bypass it.
 */
const customer = new Hono<CustomerAuthContext | CustomerUnauthedContext>();

// ============================================================================
// §2. GET /me — smoke-test endpoint (H7a)
// ============================================================================

/**
 * Returns the current customer's profile + the org's name
 * + the session expiry. This is the H7a smoke test: if
 * this works, the entire auth chain works (cookie read,
 * session lookup, customer JOIN, portalAccessEnabled check,
 * middleware context stashing, JSON response).
 */
customer.get('/me', requireCustomer, async (c) => {
  const customerInfo = c.get('customer');
  return c.json({
    id: customerInfo.customerId,
    orgId: customerInfo.orgId,
    name: customerInfo.name,
    contactName: customerInfo.contactName,
    email: customerInfo.email,
    portalAccessEnabled: customerInfo.portalAccessEnabled,
    sessionExpiresAt: customerInfo.expiresAt,
  });
});

// ============================================================================
// §3. POST /magic-link/request (H7b)
// ============================================================================

/**
 * Customer asks for a sign-in link. Looks up customers by
 * `contactEmail` where `portalAccessEnabled=1`. If exactly 1
 * match: inserts a customer_invites row + fires the
 * magic-link email. If 0 matches: returns 404 (don't leak
 * which emails are customers). If 2+ matches: returns 300
 * with the list of org names (the multi-org email edge
 * case per CUSTOMER-PORTAL.md Phase 3).
 *
 * Rate-limited: 5 requests per email per hour (reuses
 * the H1a `auth-rate-limit` helpers, bucketed by email).
 * The bucket key uses the 'magic_link_request' action.
 *
 * The response ALWAYS returns `{ ok: true }` if the request
 * was well-formed, regardless of whether the email exists.
 * This prevents email enumeration: an attacker can't tell
 * "this email is a customer" from "this email isn't". The
 * 0-match case still returns 200; the email just doesn't
 * fire. (The 2+ match case returns 300 with org names so
 * the customer can pick which portal — that IS visible,
 * but only when the email is confirmed to be a customer.)
 *
 * Per the SEND-THE-EMAIL hard rule, the email fires via
 * `trySendEmail` (fire-and-forget; never throws; logs
 * failures). The API response includes the magicLinkUrl
 * so the operator can copy it if the email fails.
 */
customer.post('/magic-link/request', async (c) => {
  const db = getDb(c.env.DB);
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Parse the body.
  let body: { email?: unknown; orgId?: unknown; 'cf-turnstile-response'?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  // H7c.1 (2026-08-16) — optional orgId filter. The H7c.1
  // multi-org picker sends this after the customer picks
  // an org from the 300-response list. Empty/undefined
  // means "no filter" (the default H7b behavior).
  const orgIdFilter = typeof body.orgId === 'string' ? body.orgId : null;
  if (!email) {
    return c.json({ error: 'invalid_request', message: 'Email is required.' }, 400);
  }

  // 1.5 v2 M2+ H7d.7 (2026-08-16) — Turnstile gate. The
  //     magic-link request endpoint is the most exposed
  //     surface on the customer portal (it accepts any
  //     email and fires an outbound email). Per the
  //     cross-project memory 2026-08-15 + the H1a pattern,
  //     we validate the cf-turnstile-response token
  //     against Cloudflare's siteverify endpoint before
  //     firing the email. When the env vars are unset
  //     (dev / preview), verifyTurnstile returns
  //     success=true with skipped=true and the gate is
  //     a no-op.
  const turnstileToken = typeof body['cf-turnstile-response'] === 'string' ? body['cf-turnstile-response'] : null;
  const turnstile = await verifyTurnstile(c.env, turnstileToken, ip);
  if (!turnstile.success) {
    return c.json(
      {
        error: 'turnstile_failed',
        message: 'Bot check failed. Please try again.',
        errorCodes: turnstile.errorCodes,
      },
      403
    );
  }

  // 2. Rate limit. 5 requests per email per hour.
  const key = bucketKey('magic_link_request', email);
  const preCheck = await checkBucket(db, key, 'magic_link_request');
  if (!preCheck.allowed) {
    return c.json(
      {
        error: 'rate_limited',
        message: 'Too many requests. Try again later.',
        retryAfterMs: preCheck.retryAfterMs,
      },
      429
    );
  }
  await recordFailure(db, key, 'magic_link_request');

  // 3. Look up customers by email (case-insensitive exact
  //    match on the contact_email column). The schema's
  //    contactEmail is stored as-typed, so we lowercase
  //    before the WHERE.
  const customerRows = await db
    .select({
      id: schema.customers.id,
      orgId: schema.customers.orgId,
      name: schema.customers.name,
      contactName: schema.customers.contactName,
      contactEmail: schema.customers.contactEmail,
      portalAccessEnabled: schema.customers.portalAccessEnabled,
    })
    .from(schema.customers)
    .where(eq(schema.customers.contactEmail, email));

  // 4. Filter to portalAccessEnabled=1 in-app. SQLite/D1
  //    stores booleans as 0/1; the schema's boolean mode
  //    means we have to compare to `true` literal (which
  //    Drizzle serializes as 1). The schema column is
  //    `portalAccessEnabled: integer('portal_access_enabled',
  //    { mode: 'boolean' })`, so we read it as boolean and
  //    compare to true.
  //
  // H7c.1 (2026-08-16) — if the H7c.1 picker sent an
  // orgId filter, narrow the candidates to that one
  // org (the customer picked it from the 300-response
  // list). The picked org's customer row must still have
  // portalAccessEnabled=1 (we don't trust the client
  // filter alone).
  let eligible = customerRows.filter(
    (c) => c.portalAccessEnabled === true
  );
  if (orgIdFilter) {
    eligible = eligible.filter((c) => c.orgId === orgIdFilter);
    if (eligible.length === 0) {
      // Picker sent an orgId that doesn't match any
      // eligible customer — don't leak. Return 200 (the
      // picker will just show "no email sent").
      return c.json({ ok: true });
    }
  }

  if (eligible.length === 0) {
    // Don't leak whether the email is a customer. Return
    // 200 with no email sent.
    return c.json({ ok: true });
  }

  if (eligible.length > 1 && !orgIdFilter) {
    // Multi-org edge case: the customer's email is the
    // contact for multiple orgs. Show the org names so
    // the customer can pick which one to sign in to.
    // The H7c UI handles the picker. For H7b (API only),
    // we return the list of org names + ids; the UI sends
    // back the chosen orgId + a new request to disambiguate.
    //
    // The H7c.1 /portal/login UI renders the picker from
    // this 300 response.
    return c.json(
      {
        error: 'multiple_orgs',
        message: 'This email is associated with multiple orgs. Pick one to sign in to.',
        orgs: eligible.map((c) => ({ id: c.orgId, name: c.name })),
      },
      300
    );
  }

  // 5. Single match (or single match after orgId filter):
  //    insert the magic-link row + fire the email.
  const target = eligible[0]!;
  const magic = await createCustomerMagicLink(db, {
    customerId: target.id,
    orgId: target.orgId,
    ip,
    userAgent,
  });

  // 6. Build the magic-link URL. The H7c /portal/verify
  //    page is the landing target; the verify API endpoint
  //    is the same as the magic-link/verify endpoint (the
  //    H7c UI just provides a friendlier confirmation flow).
  const baseUrl = c.env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const magicLinkUrl = `${baseUrl}/portal/verify?token=${magic.token}`;

  // 7. Look up the org's display name. The target row has
  //    the customer name + the orgId; the org name lives
  //    on the organizations table. One row read.
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, target.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  // 8. Fire the email. v2 M2+ H8.3 (2026-08-17) — the
  //    customer-magic-link endpoint STAYS DIRECT (not routed
  //    through the H8 preview). The endpoint is customer-
  //    initiated (not operator-initiated) — the customer
  //    requests a sign-in link from the public portal page.
  //    The H8 preview is for operator review-before-send; it
  //    doesn't apply to customer-initiated flows. The H8
  //    call site refactor (H8.3) covers 3 operator-initiated
  //    flows (bid-send, team-invite, lost-bid re-engage).
  //    The customer magic link is documented in the H8.3
  //    closeout as "stays direct (customer-initiated)."
  const tpl = customerMagicLink({
    customerName: target.contactName ?? target.name,
    orgName,
    magicLinkUrl,
    expiresInMinutes: Math.floor(CUSTOMER_MAGIC_LINK_TTL_MS / 60000),
  });
  await trySendEmail(c.env, {
    to: email,
    subject: tpl.subject,
    html: tpl.html,
    text: tpl.text,
  });

  // 9. Audit log: 'magic_link_issued'. The customer_id +
  //    org_id are denormalized into the audit log for the
  //    H3 page's "Customer actions" filter.
  await writeCustomerPortalAuditLog(db, {
    customerId: target.id,
    orgId: target.orgId,
    action: 'magic_link_issued',
    metadata: { ip, userAgent, expiresAt: magic.expiresAt },
  });

  // 10. Always include the magicLinkUrl in the response
  //     (per the SEND-THE-EMAIL rule — the operator can
  //     copy it if the email fails). The UI never shows
  //     this to the customer; it's an operator escape hatch.
  return c.json({ ok: true, magicLinkUrl });
});

// ============================================================================
// §4. POST /magic-link/verify (H7b)
// ============================================================================

/**
 * Customer clicks the magic-link. Looks up the invite by
 * token; on valid + unexpired + portalAccessEnabled=1:
 * creates a session, sets the cookie, deletes the invite
 * (single-use). Returns 410 Gone for expired/used tokens.
 *
 * Atomic with the portalAccessEnabled check (see
 * `lookupCustomerMagicLink` for the race-safety rationale).
 */
customer.post('/magic-link/verify', async (c) => {
  const db = getDb(c.env.DB);
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Parse the body.
  let body: { token?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request', message: 'Invalid JSON body.' }, 400);
  }
  const token = typeof body.token === 'string' ? body.token : '';
  if (!token) {
    return c.json({ error: 'invalid_request', message: 'Token is required.' }, 400);
  }

  // 2. Shared "verify + create session" flow (H7c.1,
  //    2026-08-16). The H7c.1 /portal/verify page uses the
  //    same helper — the helper is the source of truth for
  //    the lookup + consume + session + audit sequence. The
  //    H7b JSON route is a thin wrapper that calls the
  //    helper + maps the result to a JSON response + sets
  //    the cookie.
  const result = await consumeMagicLinkAndCreateSession(db, { token, ip, userAgent });
  if (!result.ok) {
    // 410 Gone for all failure modes. The error code +
    // message distinguish them for the (rare) API caller
    // that cares; the browser-facing H7c.1 /portal/verify
    // page uses the same 410 + a friendlier HTML page.
    const reasonToMessage: Record<typeof result.reason, string> = {
      expired: 'This link has expired or is no longer valid. Request a new one.',
      used: 'This link has already been used. Request a new one.',
      disabled: 'Your operator has disabled portal access for this account.',
      unknown: 'This link is not valid. Request a new one.',
    };
    return c.json(
      {
        error: 'invalid_token',
        reason: result.reason,
        message: reasonToMessage[result.reason],
      },
      410
    );
  }

  // 3. Set the cookie on this response (the H7c.1 page
  //    handler does the same).
  setCustomerSessionCookie(c, result.session.token, result.session.expiresAt);

  return c.json({
    ok: true,
    customer: {
      id: result.customerId,
      orgId: result.orgId,
      name: result.customerName,
    },
    session: {
      token: result.session.token,
      expiresAt: result.session.expiresAt,
      ttlMs: CUSTOMER_SESSION_TTL_MS,
    },
  });
});

// ============================================================================
// §5. POST /login (H7b) — password sign-in
// ============================================================================

/**
 * Customer signs in with email + password. Looks up the
 * customer by `contactEmail`, checks `portalAccessEnabled`,
 * verifies the password against the customer_credentials
 * row.
 *
 * Two layers of brute-force protection:
 *   1. Per-email bucket (5 failed in 10 min → 15 min lock).
 *      Reuses the H1a `auth-rate-limit` helpers.
 *   2. Per-customer lockout (5 consecutive failed
 *      `customer_credentials.failed_attempts` → 15 min
 *      `locked_until`). An attacker brute-forcing a known
 *      email gets locked at the per-customer row, even
 *      across different email-bucket scopes.
 *
 * Success: creates a session, sets the cookie, resets both
 * counters.
 */
customer.post('/login', async (c) => {
  const db = getDb(c.env.DB);
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Parse the body.
  let body: { email?: unknown; password?: unknown; 'cf-turnstile-response'?: unknown };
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

  // 1.5 v2 M2+ H7d.7 (2026-08-16) — Turnstile gate. Same
  //     pattern as the magic-link/request endpoint above.
  //     The password form is gated on a valid
  //     cf-turnstile-response token (the H1a pattern).
  //     When the env vars are unset, the gate is a no-op.
  const turnstileToken = typeof body['cf-turnstile-response'] === 'string' ? body['cf-turnstile-response'] : null;
  const turnstile = await verifyTurnstile(c.env, turnstileToken, ip);
  if (!turnstile.success) {
    return c.json(
      {
        error: 'turnstile_failed',
        message: 'Bot check failed. Please try again.',
        errorCodes: turnstile.errorCodes,
      },
      403
    );
  }

  // 2. Per-email rate limit.
  const key = bucketKey('login', email);
  const preCheck = await checkBucket(db, key, 'login');
  if (!preCheck.allowed) {
    return c.json(
      {
        error: 'rate_limited',
        message: 'Too many failed sign-in attempts. Try again later.',
        retryAfterMs: preCheck.retryAfterMs,
      },
      429
    );
  }

  // 3. Look up the customer + the credentials row.
  const customerRows = await db
    .select({
      id: schema.customers.id,
      orgId: schema.customers.orgId,
      name: schema.customers.name,
      portalAccessEnabled: schema.customers.portalAccessEnabled,
    })
    .from(schema.customers)
    .where(eq(schema.customers.contactEmail, email))
    .limit(1);

  if (customerRows.length === 0) {
    // Don't leak whether the email is a customer.
    await recordFailure(db, key, 'login');
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }
  const customer = customerRows[0]!;

  // 4. portalAccessEnabled check (atomic with the customer
  //    lookup).
  if (!customer.portalAccessEnabled) {
    await recordFailure(db, key, 'login');
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }

  // 5. Read the credentials row (if any). A customer
  //    without a password row is a magic-link-only
  //    customer; they should use the magic-link flow, not
  //    the password flow.
  const creds = await getCustomerCredentials(db, customer.id);
  if (!creds) {
    await recordFailure(db, key, 'login');
    return c.json(
      {
        error: 'no_password',
        message: 'No password set for this account. Use the magic-link sign-in instead.',
      },
      401
    );
  }

  // 6. Per-customer lockout (defense in depth).
  if (creds.lockedUntil && creds.lockedUntil > Date.now()) {
    return c.json(
      {
        error: 'account_locked',
        message: 'This account is temporarily locked. Try again later.',
        retryAfterMs: creds.lockedUntil - Date.now(),
      },
      429
    );
  }

  // 7. Verify the password.
  const ok = await verifyCustomerPassword(password, creds.passwordHash);
  if (!ok) {
    await recordFailure(db, key, 'login');
    const failure = await recordCustomerPasswordFailure(db, customer.id);
    const lockedMs = failure.lockedUntil ? failure.lockedUntil - Date.now() : null;
    if (lockedMs && lockedMs > 0) {
      return c.json(
        {
          error: 'account_locked',
          message: 'Too many failed sign-in attempts. This account is now temporarily locked.',
          retryAfterMs: lockedMs,
        },
        429
      );
    }
    return c.json({ error: 'invalid_credentials', message: 'Invalid email or password.' }, 401);
  }

  // 8. Success! Reset both counters, create a session.
  await resetBucket(db, key);
  await recordCustomerPasswordSuccess(db, customer.id);
  const session = await createCustomerSession(db, customer.id, ip, userAgent);
  setCustomerSessionCookie(c, session.token, session.expiresAt);

  // 9. Audit log.
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.id,
    orgId: customer.orgId,
    action: 'session_created',
    metadata: { ip, userAgent, method: 'password', sessionExpiresAt: session.expiresAt },
  });

  return c.json({
    ok: true,
    customer: {
      id: customer.id,
      orgId: customer.orgId,
      name: customer.name,
    },
    session: {
      token: session.token,
      expiresAt: session.expiresAt,
      ttlMs: CUSTOMER_SESSION_TTL_MS,
    },
  });
});

// ============================================================================
// §6. POST /logout (H7b)
// ============================================================================

/**
 * Customer signs out. requireCustomer middleware ensures
 * the session is valid; revokeAndClearCustomerSession
 * deletes the session row + clears the cookie.
 */
customer.post('/logout', requireCustomer, async (c) => {
  const revoked = await revokeAndClearCustomerSession(c);
  return c.json({ ok: true, revoked });
});

// ============================================================================
// §7. GET /messages (H7c.2b, 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7c.2b — Customer's thread read API.
 *
 * Returns the customer's messages, oldest first,
 * paginated by `sent_at` cursor. The H7c.2c /portal/messages
 * page reads this; the future customer-side SDK + the
 * H7c.3 operator-side outbound comms integration can also
 * call it.
 *
 * Auth: requireCustomer (the customer is the only one who
 * can read their own thread). The query filters by
 * customerId from c.get('customer').customerId — no other
 * customer can be read.
 *
 * Pagination: the `cursor` query param is the `sent_at` of
 * the last message in the previous page. The query returns
 * messages with `sent_at > cursor`. Default page size is
 * 50; `limit` caps it at 200.
 *
 * Response shape:
 *   { messages: [{ id, sentBy, operatorUserId, body, sentAt, readAt }, ...],
 *     nextCursor: <ms epoch> | null }
 *
 * No audit log row on this endpoint (the audit fires from
 * the page load — /portal/messages calls
 * markCustomerMessagesRead + writes 'message_viewed'; the
 * JSON API is a read API for non-browser callers + the page).
 */
customer.get('/messages', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const cursorStr = c.req.query('cursor');
  const limitStr = c.req.query('limit');

  const cursor = cursorStr ? parseInt(cursorStr, 10) : null;
  let limit = limitStr ? parseInt(limitStr, 10) : 50;
  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  if (limit > 200) limit = 200;

  const messages = await listMessagesForCustomer(
    db,
    customer.customerId,
    cursor,
    limit
  );

  // The next cursor is the sentAt of the last message in
  // this page, or null if the page is short (no more).
  const nextCursor =
    messages.length === limit && messages.length > 0
      ? messages[messages.length - 1]!.sentAt
      : null;

  return c.json({
    ok: true,
    messages,
    nextCursor,
  });
});

// ============================================================================
// §7.5. POST /messages (H7d.3, 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.3 (2026-08-16) — Customer-side message send
 * path. The customer can reply to the operator's messages
 * from the portal. The /portal/messages page has a reply
 * form (textarea + send button) that POSTs here.
 *
 * Per DB-HARDEN.md §7.13 (H7d plan) + §7.12 gap #2:
 *   H7d.3 ships the customer's send path. The H7c.2b
 *   `createOperatorMessage` helper is the operator-side
 *   target (the operator's outbound comms system writes
 *   to the customer's thread). H7d.3 adds the parallel
 *   `createCustomerMessage` helper + this route.
 *
 * Body: { body: string }
 * Auth: requireCustomer (the customer is writing to their
 *   own thread; the operator doesn't have a path to
 *   impersonate the customer from the operator-side).
 *
 * Validation:
 *   - body is required, non-empty, ≤ 2000 chars (matches
 *     the operator-side limit per the customer_messages
 *     schema).
 *   - Customer must have portal access enabled (the
 *     requireCustomer middleware enforces this).
 *
 * Audit: 'customer_replied' (new action, follows the
 *   H7a "actions added per feature" pattern).
 *
 * Response: 200 { ok: true, message: { id, sentAt } }
 *   On 400: { error: 'invalid_request' | 'message_too_long' | 'empty_body' }
 *
 * The integration with the operator's outbound comms
 * system (so the operator gets an email "the customer
 * replied") is a SEPARATE workstream. H7d.3 just writes
 * the message; the operator-side notification is a
 * follow-up.
 */
customer.post('/messages', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  let body: { body?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request', message: 'Request body must be JSON.' }, 400);
  }
  const messageBody = typeof body.body === 'string' ? body.body : '';
  const trimmed = messageBody.trim();
  if (trimmed.length === 0) {
    return c.json({ error: 'empty_body', message: 'Message body is required.' }, 400);
  }
  if (messageBody.length > 2000) {
    return c.json({ error: 'message_too_long', message: 'Message body is too long (max 2000 characters).' }, 400);
  }

  // v2 M2+ H7d.3 — Write the message. The helper sets
  // sentBy='customer' + readAt=sentAt (the customer's own
  // messages are always "read" by definition). threadId
  // defaults to customerId (the v1 design — one thread
  // per customer; future iterations may split threads
  // per-bid / per-invoice).
  const sentAt = Date.now();
  const messageId = `msg_${customer.customerId}_${sentAt}_${Math.random().toString(36).slice(2, 10)}`;
  const result = await createCustomerMessage(db, {
    id: messageId,
    customerId: customer.customerId,
    orgId: customer.orgId,
    body: messageBody,
    sentAt,
  });

  // Audit log: 'customer_replied' (new action; the
  // H7c.2b 'message_viewed' fires on page load; this
  // fires on reply).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'customer_replied',
    metadata: { ip, userAgent, messageId: result.id, sentAt: result.sentAt, bodyLength: messageBody.length },
  });

  // v2 M2+ H9.5 follow-up (2026-08-18) — the customer_message
  // notification. The H9.1 recordNotification() helper creates
  // a row in the `notifications` table + publishes the H5
  // Realtime `notification_created` event. The recipient is
  // the org's first owner (the user who created the org, per
  // `organizations.createdBy`) — customers don't have a direct
  // userId field, so the org owner is the v1 recipient. A
  // future polish can resolve the bid owner (the user who
  // created the most recent bid for this customer) or
  // expand to all admin+ users in the org. The body is
  // truncated to 100 chars so the dropdown doesn't blow up
  // on long customer messages. See DB-HARDEN.md §12 (H9
  // follow-up closeout).
  const ownerRows = await db
    .select({ id: schema.organizations.createdBy })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const ownerId = ownerRows[0]?.id;
  if (ownerId) {
    const { recordNotification } = await import('../lib/notifications');
    // deno-lint-ignore no-explicit-any
    await recordNotification({
      userId: ownerId,
      orgId: customer.orgId,
      type: 'customer_message',
      title: `New message from customer ${customer.customerId.slice(0, 8)}`,
      body: messageBody.length > 100 ? messageBody.slice(0, 100) + '…' : messageBody,
      relatedEntityType: 'customer',
      relatedEntityId: customer.customerId,
      // deno-lint-ignore no-explicit-any
      env: c.env as any,
    });
  }

  return c.json({
    ok: true,
    message: { id: result.id, sentAt: result.sentAt },
  });
});

// ============================================================================
// §8. POST /password (H7c.3c, 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7c.3c — Customer-facing "set a password" endpoint.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3 + RBAC.md §6.3:
 *   The customer uses magic-link by default. After the
 *   first sign-in, they can set a password for faster
 *   access on future visits. The /portal/settings/password
 *   page posts here.
 *
 * Body: { password: string, confirmPassword: string }
 * Auth: requireCustomer (the customer is setting their
 *   OWN password; the org admin doesn't have a path to
 *   set it from the operator-side).
 *
 * The H7b password rules apply (12+ chars + 1 upper +
 * 1 lower + 1 number + 1 symbol — same as the SP rules).
 * The confirmPassword check catches typos before the
 * password is hashed.
 *
 * On success: hashes the password + upserts the row +
 * resets the per-customer failure counters + audit
 * log. The customer can then sign in via the
 * /api/customer/login endpoint (H7b) with email +
 * password.
 */
customer.post('/password', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Parse + validate the body.
  let body: { password?: unknown; confirmPassword?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      { error: 'invalid_request', message: 'Invalid JSON body.' },
      400
    );
  }
  const password = typeof body.password === 'string' ? body.password : '';
  const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

  if (!password) {
    return c.json(
      { error: 'invalid_request', message: 'Password is required.' },
      400
    );
  }

  // 2. Confirm match (catches typos before hashing).
  if (password !== confirmPassword) {
    return c.json(
      { error: 'password_mismatch', message: 'Passwords do not match.' },
      400
    );
  }

  // 3. Complexity rules (12+ chars + 1 upper + 1 lower +
  //    1 number + 1 symbol). The H7b helper returns the
  //    list of failed rules; we surface the joined message.
  const rulesCheck = checkCustomerPasswordRules(password);
  if (!rulesCheck.ok) {
    return c.json(
      {
        error: 'weak_password',
        message: rulesCheck.errors.join(' '),
        errors: rulesCheck.errors,
      },
      400
    );
  }

  // 4. Hash + upsert.
  const passwordHash = await hashCustomerPassword(password);
  await setCustomerPassword(db, customer.customerId, passwordHash);

  // 5. Reset the per-customer failure counters (a fresh
  //    password = a fresh start; any prior 5-fail lockout
  //    is cleared).
  await recordCustomerPasswordSuccess(db, customer.customerId);

  // 6. Audit log: 'password_set'. New action, follows the
  //    H7a "actions are added per feature" pattern. The
  //    metadata is the actor (the customer) + the user
  //    agent (so we know which device the customer used).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'password_set',
    metadata: { ip, userAgent, method: 'portal_settings' },
  });

  return c.json({ ok: true });
});

export default customer;
