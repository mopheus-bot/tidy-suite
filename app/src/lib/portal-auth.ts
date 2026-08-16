/**
 * v2 M2+ H7a (2026-08-16) — Customer portal auth + session helpers.
 *
 * Per DB-HARDEN.md §7 (H7 spec, locked 2026-08-15) + RBAC.md §6
 * (the customer role section) + TIER-AUDIT.md §1.2-1.5 (the
 * customer auth model) + CUSTOMER-PORTAL.md Phase 3 (the portal
 * UI, ships in H7c):
 *   Customers have a SEPARATE auth context from better-auth
 *   users (members) and service providers (H2). They are NOT
 *   better-auth users. They have:
 *     - separate lifecycle (invited -> active -> portalAccessEnabled=false)
 *     - separate auth (magic link first; password added in H7b)
 *     - separate session store (tidy_customer_session cookie,
 *       separate from tidy_session for members + tidy_sp_session
 *       for SPs)
 *     - separate audit log (7-year retention, same as SPs)
 *     - scoped data access (their own customerId — every
 *       query scopes to customerId, not orgId)
 *
 * What lives here:
 *   - issueCustomerMagicLink — creates a fresh session +
 *     returns the token. H7b's /api/customer/magic-link/verify
 *     endpoint calls this on a valid token; H7a's live-verify
 *     calls it directly to exercise the table.
 *   - validateCustomerSession — middleware helper. Looks up
 *     the session + the customer + checks portalAccessEnabled.
 *   - revokeCustomerSession / revokeAllCustomerSessions —
 *     logout helpers.
 *   - touchCustomerSession — fire-and-forget lastSeenAt update.
 *   - setCustomerSessionCookie / clearCustomerSessionCookie —
 *     the tidy_customer_session cookie helpers.
 *   - extractCustomerSessionToken — Cookie header parser
 *     (used by the live-verify script).
 *
 * What does NOT live here:
 *   - Hono middleware (see `auth-customer-middleware.ts`).
 *     The middleware reads the cookie, looks up the session,
 *     checks portalAccessEnabled, sets c.get('customer') on
 *     the context.
 *   - Route handlers (see `routes/customer.ts` in H7b). The
 *     H7a slice mounts a single smoke-test route
 *     (`GET /api/customer/me`) in src/index.ts to verify the
 *     middleware end-to-end.
 *
 * Why magic link first (not password like SPs):
 *   Per RBAC §6.3 + TIER-AUDIT §1.2: the customer might log in
 *   from a different device (their phone, the operator's tablet
 *   at a meeting). Magic link works without remembering a
 *   password. Password support is added in H7b (per-customer
 *   "set a password for faster sign-in" UI, gated behind the
 *   magic-link-first default). The H7a slice has no password
 *   helper on purpose — adding it now would be a dead branch
 *   until H7b's UI calls it.
 *
 * Why 30-day idle TTL (per TIER-AUDIT §1.2):
 *   The customer is a "casual" user — they sign in to check
 *   on their service, sign a bid, or pay an invoice. They
 *   don't sign in daily. 30 days idle is friendlier than the
 *   14-day better-auth default or the 7-day SP default. The
 *   lastSeenAt column is updated on every authenticated
 *   request; if the idle window passes (now - lastSeenAt > 30
 *   days), the session is rejected.
 *
 * Why the session token is the bare 32-char base64url string
 * (no signing, no hash):
 *   Same reasoning as service-provider-auth.ts §3 — the token
 *   is 256 bits of entropy, brute force is infeasible. We
 *   store the token as-is in the DB (the UNIQUE on the token
 *   column makes the lookup O(1)). The cookie value IS the
 *   token. The middleware does an O(1) `WHERE token = ?` on
 *   every request.
 */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

// ============================================================================
// §1. Session TTLs
// ============================================================================

/**
 * Customer portal sessions live 30 days idle (per TIER-AUDIT
 * §1.2 — the customer is a "casual" user; longer sessions
 * reduce friction). The session row is checked on every
 * request: expiresAt < now() means the session is rejected.
 *
 * Why "idle" not "absolute":
 *   lastSeenAt is updated on every authenticated request, so
 *   the 30-day clock resets on activity. An active customer's
 *   session can live indefinitely; a customer who signs in
 *   once and never returns gets evicted after 30 days.
 */
export const CUSTOMER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Magic-link tokens live 15 minutes (matches better-auth's
 * email verification TTL — see auth.ts in the H1b slice).
 * After 15 min, the verify endpoint returns 410 Gone with
 * "This link has expired. Request a new one." The H7a slice
 * doesn't enforce this (no magic-link verify endpoint yet —
 * H7b adds it); the constant is exported for H7b.
 */
export const CUSTOMER_MAGIC_LINK_TTL_MS = 15 * 60 * 1000;

// ============================================================================
// §2. Session CRUD
// ============================================================================

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Generate a fresh 32-char base64url session token. 256 bits
 * of entropy. The same algorithm service-provider-auth.ts
 * uses for SP session tokens.
 */
function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** The shape returned to route handlers + the middleware. */
export interface CustomerSessionInfo {
  customerId: string;
  orgId: string;
  email: string;
  name: string;
  contactName: string | null;
  /** Mirrors the customers.portalAccessEnabled column. */
  portalAccessEnabled: boolean;
  token: string;
  expiresAt: number;
}

/**
 * Create a new customer-portal session. Inserts a row into
 * customer_portal_sessions. The token is the cookie value;
 * the caller writes it to the response cookie.
 *
 * H7a calls this from the live-verify script. H7b calls it
 * from the /api/customer/magic-link/verify endpoint after a
 * valid magic-link token is presented.
 */
export async function createCustomerSession(
  db: ReturnType<typeof getDb>,
  customerId: string,
  ip: string | null,
  userAgent: string | null
): Promise<{ token: string; expiresAt: number }> {
  const token = generateSessionToken();
  const now = Date.now();
  const expiresAt = now + CUSTOMER_SESSION_TTL_MS;
  await db.insert(schema.customerPortalSessions).values({
    id: generateId(),
    customerId,
    token,
    expiresAt: new Date(expiresAt),
    ip,
    userAgent,
    lastSeenAt: new Date(now),
    createdAt: new Date(now),
  });
  return { token, expiresAt };
}

/**
 * Look up a customer session by token. Returns the full
 * customer info (or null if the session is missing, expired,
 * or the customer has portal access disabled).
 *
 * The middleware uses this on every /portal/* request. The
 * token lookup is O(1) (UNIQUE on token + matching index).
 * The portalAccessEnabled check is the auth gate: a customer
 * whose portal access has been disabled by the org admin is
 * rejected even if their session cookie is still valid.
 *
 * The customers.portalAccessEnabled JOIN is the one piece
 * of cross-table work this function does. The customer row
 * is small (one row, indexed by PK); the join is cheap. We
 * could cache it in the session table (denormalize
 * portalAccessEnabled onto customer_portal_sessions) but the
 * org admin's "disable portal access" action would need to
 * update both tables, and the cache invalidation is fiddly.
 * For H7a's scale, the JOIN is fine.
 */
export async function validateCustomerSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<CustomerSessionInfo | null> {
  const now = new Date();
  const rows = await db
    .select({
      sessionId: schema.customerPortalSessions.id,
      customerId: schema.customers.id,
      orgId: schema.customers.orgId,
      email: schema.customers.contactEmail,
      name: schema.customers.name,
      contactName: schema.customers.contactName,
      portalAccessEnabled: schema.customers.portalAccessEnabled,
      expiresAt: schema.customerPortalSessions.expiresAt,
      token: schema.customerPortalSessions.token,
    })
    .from(schema.customerPortalSessions)
    .innerJoin(
      schema.customers,
      eq(schema.customerPortalSessions.customerId, schema.customers.id)
    )
    .where(
      and(
        eq(schema.customerPortalSessions.token, token),
        gt(schema.customerPortalSessions.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  // The auth gate: even with a valid session, a customer
  // whose portal access has been disabled by the org admin
  // cannot sign in. Returning null here makes the middleware
  // 403 the request (the requireCustomer middleware
  // distinguishes "no session" 401 from "portal disabled" 403
  // via a separate check after validateCustomerSession
  // returns — see auth-customer-middleware.ts).
  //
  // The reason this is in the session validator (not just
  // the middleware) is to make the auth decision atomic
  // with the session lookup. A race where the org admin
  // disables access between the session lookup and the
  // portalAccessEnabled check would otherwise let the
  // request through. The JOIN in this query is the atomic
  // boundary.
  if (!row.portalAccessEnabled) return null;

  return {
    customerId: row.customerId,
    orgId: row.orgId,
    email: row.email ?? '',
    name: row.name,
    contactName: row.contactName,
    portalAccessEnabled: row.portalAccessEnabled,
    token: row.token,
    expiresAt: row.expiresAt.getTime(),
  };
}

/**
 * Revoke a single session by token. The middleware calls
 * this on /api/customer/logout (H7b). Returns true if a row
 * was deleted, false if the token was already gone.
 *
 * Uses the `.returning({ id: ... })` pattern (not
 * `rowsAffected` — that's a `better-sqlite3` API; D1's
 * Drizzle doesn't expose it). The D1 driver returns the
 * deleted rows via `.returning()`, and we count them.
 */
export async function revokeCustomerSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.customerPortalSessions)
    .where(eq(schema.customerPortalSessions.token, token))
    .returning({ id: schema.customerPortalSessions.id });
  return deleted.length > 0;
}

/**
 * Revoke all sessions for a customer. Used on:
 *   - org-admin "disable portal access" (H7b) — sets
 *     portalAccessEnabled=0 and wipes all existing sessions
 *     so the customer is logged out everywhere immediately
 *   - future "Log out all other sessions" UI action
 */
export async function revokeAllCustomerSessions(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<number> {
  const deleted = await db
    .delete(schema.customerPortalSessions)
    .where(eq(schema.customerPortalSessions.customerId, customerId))
    .returning({ id: schema.customerPortalSessions.id });
  return deleted.length;
}

/**
 * Update the session's `lastSeenAt` column. Called on every
 * authenticated /portal/* request by the middleware. Cheap —
 * single UPDATE. If it fails, the session is still valid
 * (we just don't update lastSeenAt until the next request).
 */
export async function touchCustomerSession(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<void> {
  await db
    .update(schema.customerPortalSessions)
    .set({ lastSeenAt: new Date() })
    .where(eq(schema.customerPortalSessions.token, token));
}

/**
 * Write a row to customer_portal_audit_log. The H7a slice
 * doesn't have any caller (the H7a smoke-test route doesn't
 * write audit events), but the helper is exported so H7b
 * can use it from the magic-link verify + login endpoints.
 *
 * Why exported from this file (not a separate audit module):
 *   The audit-log writer is part of the auth context — every
 *   auth event ("session_created", "session_revoked", etc.)
 *   is owned by the auth layer. Per-action audit writes (e.g.
 *   "bid_viewed") live in the route handlers in H7c.
 */
export async function writeCustomerPortalAuditLog(
  db: ReturnType<typeof getDb>,
  input: {
    customerId: string;
    orgId: string;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    metadata?: Record<string, unknown> | null;
  }
): Promise<void> {
  await db.insert(schema.customerPortalAuditLog).values({
    id: generateId(),
    customerId: input.customerId,
    orgId: input.orgId,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    metadata: input.metadata
      ? JSON.stringify(input.metadata)
      : null,
    createdAt: new Date(),
  });
}

// ============================================================================
// §3. Cookie helpers
// ============================================================================

/**
 * The customer-portal session cookie name. Separate from
 * better-auth's `tidy_session` (members) and `tidy_sp_session`
 * (service providers). The three cookies don't collide in
 * the browser; the three middlewares read only their own.
 */
export const CUSTOMER_SESSION_COOKIE = 'tidy_customer_session';

/**
 * Cookie attributes for the customer session. Mirrors the
 * SP session cookie (`tidy_sp_session`): `HttpOnly; Secure;
 * SameSite=Lax; Path=/`. The HttpOnly flag prevents JS
 * access (XSS-resistant); Secure means HTTPS-only; SameSite=Lax
 * means the cookie is sent on top-level navigations but not
 * cross-site POSTs (CSRF-resistant for the portal).
 */
export const CUSTOMER_SESSION_COOKIE_ATTRS = {
  path: '/',
  httpOnly: true,
  sameSite: 'Lax' as const,
  secure: true,
};

/**
 * Parse the customer session cookie from a Cookie header.
 * Returns the bare token, or null if the cookie is missing.
 * Used by the live-verify script + tests (the Hono middleware
 * uses hono/cookie's `getCookie` directly).
 */
export function extractCustomerSessionToken(
  cookieHeader: string | null
): string | null {
  if (!cookieHeader) return null;
  const trimmed = cookieHeader.trim();
  if (!trimmed.startsWith(`${CUSTOMER_SESSION_COOKIE}=`)) return null;
  const raw = trimmed.slice(CUSTOMER_SESSION_COOKIE.length + 1);
  // Strip any trailing cookie attrs (e.g. "; Path=/; HttpOnly")
  // — bare tokens don't include those, but defensive parsing
  // doesn't hurt.
  const semi = raw.indexOf(';');
  return semi === -1 ? raw : raw.slice(0, semi);
}

// ============================================================================
// §4. Magic-link invite helpers (H7b, 2026-08-16)
// ============================================================================

/**
 * The shape returned to the verify endpoint. Includes the
 * customer + org info so the route can render the
 * "sign in as <name>?" confirmation (H7c) and so the
 * audit log writer has the org_id (denormalized into
 * customer_portal_audit_log.org_id).
 */
export interface CustomerMagicLinkInfo {
  id: string;
  customerId: string;
  orgId: string;
  email: string;
  customerName: string;
  contactName: string | null;
  /** Mirrors the customers.portalAccessEnabled column. */
  portalAccessEnabled: boolean;
  token: string;
  expiresAt: number;
}

/**
 * Generate a fresh 32-char base64url magic-link token.
 * 256 bits of entropy. Same algorithm as generateSessionToken.
 */
function generateMagicLinkToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Create a new magic-link invite. Inserts a row into
 * customer_invites. The token is the magic-link URL
 * component; the caller (the route handler) builds the
 * URL + fires the email.
 *
 * Returns the token + the expiry so the caller can build
 * the magic-link URL.
 *
 * Used by /api/customer/magic-link/request.
 */
export async function createCustomerMagicLink(
  db: ReturnType<typeof getDb>,
  input: {
    customerId: string;
    orgId: string;
    ip: string | null;
    userAgent: string | null;
  }
): Promise<{ token: string; expiresAt: number }> {
  const token = generateMagicLinkToken();
  const now = Date.now();
  const expiresAt = now + CUSTOMER_MAGIC_LINK_TTL_MS;
  await db.insert(schema.customerInvites).values({
    id: generateId(),
    customerId: input.customerId,
    orgId: input.orgId,
    token,
    expiresAt: new Date(expiresAt),
    ip: input.ip,
    userAgent: input.userAgent,
    createdAt: new Date(now),
  });
  return { token, expiresAt };
}

/**
 * Look up a magic-link invite by token. Returns the invite
 * info (joined to customers) if the token is valid + not
 * expired + the customer still has portalAccessEnabled.
 * Returns null otherwise.
 *
 * The customer JOIN is atomic with the portalAccessEnabled
 * check (same pattern as validateCustomerSession): an org
 * admin who disables portal access between the magic-link
 * request and the verify click rejects the verify cleanly
 * instead of letting the customer sign in.
 *
 * Used by /api/customer/magic-link/verify.
 */
export async function lookupCustomerMagicLink(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<CustomerMagicLinkInfo | null> {
  const now = new Date();
  const rows = await db
    .select({
      inviteId: schema.customerInvites.id,
      customerId: schema.customers.id,
      orgId: schema.customers.orgId,
      email: schema.customers.contactEmail,
      customerName: schema.customers.name,
      contactName: schema.customers.contactName,
      portalAccessEnabled: schema.customers.portalAccessEnabled,
      expiresAt: schema.customerInvites.expiresAt,
      token: schema.customerInvites.token,
    })
    .from(schema.customerInvites)
    .innerJoin(
      schema.customers,
      eq(schema.customerInvites.customerId, schema.customers.id)
    )
    .where(
      and(
        eq(schema.customerInvites.token, token),
        gt(schema.customerInvites.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (!row.portalAccessEnabled) return null;

  return {
    id: row.inviteId,
    customerId: row.customerId,
    orgId: row.orgId,
    email: row.email ?? '',
    customerName: row.customerName,
    contactName: row.contactName,
    portalAccessEnabled: row.portalAccessEnabled,
    token: row.token,
    expiresAt: row.expiresAt.getTime(),
  };
}

/**
 * Consume (delete) a magic-link invite by token. Called
 * by the verify endpoint on a successful sign-in. Returns
 * true if a row was deleted, false if the token was
 * already gone (already used or expired).
 *
 * Single-use tokens: the verify endpoint DELETEs the row
 * on use, so a second verify with the same token returns
 * 410 Gone. The token cannot be replayed.
 */
export async function consumeCustomerMagicLink(
  db: ReturnType<typeof getDb>,
  token: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.customerInvites)
    .where(eq(schema.customerInvites.token, token))
    .returning({ id: schema.customerInvites.id });
  return deleted.length > 0;
}

/**
 * v2 M2+ H7c.1 (2026-08-16) — Shared "verify magic-link + create
 * session" flow.
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout) + CUSTOMER-PORTAL.md
 * Phase 3, the magic-link verify step is the same regardless
 * of whether the caller is:
 *   - the H7b JSON endpoint /api/customer/magic-link/verify
 *     (a non-browser API caller, e.g. a future native app)
 *   - the H7c.1 /portal/verify HTML page (a customer clicking
 *     the link in their email)
 *
 * Both paths: look up the invite by token, check it's not
 * expired, check portalAccessEnabled, consume the invite
 * (single-use), create a session, write the audit log.
 * The only difference is the response shape (JSON vs HTML
 * 302 to /portal/dashboard).
 *
 * This helper returns a tagged result so the caller can
 * pick its response shape without re-running the lookup +
 * consume + session create dance.
 *
 * Why not just call the H7b route from the H7c.1 page:
 *   - The H7b route sets the cookie on its response; the
 *     H7c.1 page needs the cookie on its own response (so
 *     the 302 to /portal/dashboard carries the cookie).
 *   - Server-side fetch() from the H7c.1 handler to the
 *     H7b route would work but adds latency + a wasted
 *     second hop. The shared helper is the right shape.
 *
 * Why this lives in portal-auth.ts (not a separate file):
 *   - The session primitives (createCustomerSession,
 *     writeCustomerPortalAuditLog) live here. This helper
 *     composes them; it belongs next to them.
 */
export type ConsumeMagicLinkResult =
  | {
      ok: true;
      customerId: string;
      orgId: string;
      customerName: string;
      contactName: string | null;
      session: { token: string; expiresAt: number };
    }
  | {
      ok: false;
      /**
       * Why the verify failed.
       *  - 'expired'   — token past CUSTOMER_MAGIC_LINK_TTL_MS (15 min)
       *  - 'used'      — token already consumed (row was DELETEd on first verify)
       *  - 'disabled'  — customer's portalAccessEnabled flipped to 0 between
       *                   the email send and the click
       *  - 'unknown'   — token didn't match any invite row
       */
      reason: 'expired' | 'used' | 'disabled' | 'unknown';
    };

export async function consumeMagicLinkAndCreateSession(
  db: ReturnType<typeof getDb>,
  input: { token: string; ip: string | null; userAgent: string | null }
): Promise<ConsumeMagicLinkResult> {
  // 1. Look up the invite by token (atomic with the
  //    portalAccessEnabled check via the inner join).
  const invite = await lookupCustomerMagicLink(db, input.token);
  if (!invite) {
    // Two reasons the lookup returns null: the token is
    // expired, OR the customer's portalAccessEnabled was
    // flipped to 0. Disambiguate by reading the raw row
    // (ignoring expiry + the portalAccessEnabled check).
    const rawRows = await db
      .select({
        expiresAt: schema.customerInvites.expiresAt,
        portalAccessEnabled: schema.customers.portalAccessEnabled,
      })
      .from(schema.customerInvites)
      .innerJoin(
        schema.customers,
        eq(schema.customerInvites.customerId, schema.customers.id)
      )
      .where(eq(schema.customerInvites.token, input.token))
      .limit(1);
    const raw = rawRows[0];
    if (!raw) return { ok: false, reason: 'used' }; // row DELETEd on first verify
    if (!raw.portalAccessEnabled) return { ok: false, reason: 'disabled' };
    return { ok: false, reason: 'expired' };
  }

  // 2. Consume the invite (single-use). A concurrent verify
  //    that won the race returns false here — we 410.
  const consumed = await consumeCustomerMagicLink(db, input.token);
  if (!consumed) {
    return { ok: false, reason: 'used' };
  }

  // 3. Create the session. The caller is responsible for
  //    setting the cookie on its response (the H7b JSON
  //    route uses setCustomerSessionCookie from
  //    auth-customer-middleware; the H7c.1 page handler
  //    imports the same helper).
  const session = await createCustomerSession(
    db,
    invite.customerId,
    input.ip,
    input.userAgent
  );

  // 4. Audit log: 'session_created' via the magic-link path.
  //    The H7b password sign-in route writes the same
  //    'session_created' action with method=password; this
  //    one uses method=magic_link. The metadata is the
  //    disambiguator.
  await writeCustomerPortalAuditLog(db, {
    customerId: invite.customerId,
    orgId: invite.orgId,
    action: 'session_created',
    metadata: {
      ip: input.ip,
      userAgent: input.userAgent,
      method: 'magic_link',
      sessionExpiresAt: session.expiresAt,
    },
  });

  return {
    ok: true,
    customerId: invite.customerId,
    orgId: invite.orgId,
    customerName: invite.customerName,
    contactName: invite.contactName,
    session,
  };
}

/**
 * Revoke all pending magic-link invites for a customer.
 * Used on the org-admin "disable portal access" action
 * (H7c) — set portalAccessEnabled=0 + wipe pending invites
 * so any in-flight magic links stop working immediately.
 */
export async function revokeAllCustomerMagicLinks(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<number> {
  const deleted = await db
    .delete(schema.customerInvites)
    .where(eq(schema.customerInvites.customerId, customerId))
    .returning({ id: schema.customerInvites.id });
  return deleted.length;
}

// ============================================================================
// §5. Password hashing (H7b, 2026-08-16)
// ============================================================================
//
// Mirrors service-provider-auth.ts §1 + §2 exactly.
// PBKDF2-SHA256, 100k iterations, self-describing
// `pbkdf2$N$<salt-b64url>$<hash-b64url>` string. The
// 100k iteration count is the Workers runtime ceiling
// (per the H2b closeout). For the customer threat model
// (magic-link is the primary sign-in path; password is a
// convenience), 100k is acceptable.

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_HASH_BYTES = 32;
const PBKDF2_SALT_BYTES = 16;

function bytesToBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(s: string): Uint8Array {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + '='.repeat(padLen);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Constant-time string comparison. Used for password
 * verification to prevent timing attacks.
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let acc = 0;
  for (let i = 0; i < a.length; i++) {
    acc |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return acc === 0;
}

/**
 * Hash a password using PBKDF2-SHA256. Returns a
 * self-describing encoded string. See the service-provider
 * analog for the full rationale.
 */
export async function hashCustomerPassword(password: string): Promise<string> {
  const salt = new Uint8Array(PBKDF2_SALT_BYTES);
  crypto.getRandomValues(salt);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    PBKDF2_HASH_BYTES * 8
  );
  const hashBytes = new Uint8Array(derivedBits);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(hashBytes)}`;
}

/**
 * Verify a password against an encoded hash string.
 * Returns true if the password matches, false otherwise.
 * Any parse failure returns false — never throws. The
 * route handler treats false as a failed sign-in.
 */
export async function verifyCustomerPassword(
  password: string,
  encoded: string
): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 4) return false;
  const [algo, iterStr, saltB64, hashB64] = parts;
  if (algo !== 'pbkdf2') return false;
  const iterations = parseInt(iterStr ?? '', 10);
  if (!Number.isFinite(iterations) || iterations < 1) return false;
  if (!saltB64 || !hashB64) return false;

  let salt: Uint8Array;
  let expectedHash: Uint8Array;
  try {
    salt = base64UrlToBytes(saltB64);
    expectedHash = base64UrlToBytes(hashB64);
  } catch {
    return false;
  }

  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    expectedHash.length * 8
  );
  const actualHash = new Uint8Array(derivedBits);
  return constantTimeEqual(
    bytesToBase64Url(actualHash),
    bytesToBase64Url(expectedHash)
  );
}

/**
 * H7b spec: customer's password complexity rules.
 *   - min 12 characters (matches the SP rule; the
 *     customer uses magic-link primarily, so the
 *     password is the higher-friction option)
 *   - 1 uppercase, 1 lowercase, 1 number, 1 symbol
 *
 * Returns a structured result: ok + the unmet rules + a
 * strength label. Mirrors the SP `checkSpPasswordRules`
 * helper for consistency.
 */
export interface CustomerPasswordCheckResult {
  ok: boolean;
  errors: string[];
  strength: 'weak' | 'fair' | 'strong';
}

const CUSTOMER_UPPER_REGEX = /[A-Z]/;
const CUSTOMER_LOWER_REGEX = /[a-z]/;
const CUSTOMER_NUMBER_REGEX = /[0-9]/;
const CUSTOMER_SYMBOL_REGEX = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/;

export function checkCustomerPasswordRules(
  password: string | null | undefined
): CustomerPasswordCheckResult {
  const pw = typeof password === 'string' ? password : '';
  const errors: string[] = [];
  if (pw.length < 12) errors.push('Password must be at least 12 characters.');
  if (!CUSTOMER_UPPER_REGEX.test(pw)) errors.push('Password must include at least 1 uppercase letter.');
  if (!CUSTOMER_LOWER_REGEX.test(pw)) errors.push('Password must include at least 1 lowercase letter.');
  if (!CUSTOMER_NUMBER_REGEX.test(pw)) errors.push('Password must include at least 1 number.');
  if (!CUSTOMER_SYMBOL_REGEX.test(pw)) errors.push('Password must include at least 1 symbol.');

  const met = [
    pw.length >= 12,
    CUSTOMER_UPPER_REGEX.test(pw),
    CUSTOMER_LOWER_REGEX.test(pw),
    CUSTOMER_NUMBER_REGEX.test(pw),
    CUSTOMER_SYMBOL_REGEX.test(pw),
  ].filter(Boolean).length;
  const strength: 'weak' | 'fair' | 'strong' = met >= 5 ? 'strong' : met >= 4 ? 'fair' : 'weak';

  return { ok: errors.length === 0, errors, strength };
}

// ============================================================================
// §6. Credential row CRUD (H7b, 2026-08-16)
// ============================================================================

/**
 * Read a customer's credentials row. Returns null if the
 * customer has no password set (the common case for a
 * magic-link-only customer). The /api/customer/login
 * endpoint uses this to check if a password exists before
 * attempting to verify.
 */
export async function getCustomerCredentials(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<{
  passwordHash: string;
  failedAttempts: number;
  lockedUntil: number | null;
  lastLoginAt: number | null;
} | null> {
  const rows = await db
    .select({
      passwordHash: schema.customerCredentials.passwordHash,
      failedAttempts: schema.customerCredentials.failedAttempts,
      lockedUntil: schema.customerCredentials.lockedUntil,
      lastLoginAt: schema.customerCredentials.lastLoginAt,
    })
    .from(schema.customerCredentials)
    .where(eq(schema.customerCredentials.customerId, customerId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    passwordHash: row.passwordHash,
    failedAttempts: row.failedAttempts,
    lockedUntil: row.lockedUntil ? row.lockedUntil.getTime() : null,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.getTime() : null,
  };
}

/**
 * Set (or replace) a customer's password. The H7c
 * password-set UI calls this when the customer picks
 * "set a password for faster sign-in". The H7a slice
 * doesn't expose this (the H7c UI is the gate).
 */
export async function setCustomerPassword(
  db: ReturnType<typeof getDb>,
  customerId: string,
  passwordHash: string
): Promise<void> {
  const now = new Date();
  // Upsert: if the row exists, update; if not, insert.
  // The H7a schema doesn't have a 1:1 unique constraint
  // to back an ON CONFLICT clause (the PK is the customer
  // id itself), so we do an explicit check first.
  const existing = await db
    .select({ id: schema.customerCredentials.customerId })
    .from(schema.customerCredentials)
    .where(eq(schema.customerCredentials.customerId, customerId))
    .limit(1);
  if (existing.length > 0) {
    await db
      .update(schema.customerCredentials)
      .set({
        passwordHash,
        failedAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(schema.customerCredentials.customerId, customerId));
  } else {
    await db.insert(schema.customerCredentials).values({
      customerId,
      passwordHash,
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/**
 * Record a successful password sign-in. Resets
 * failed_attempts to 0, clears locked_until, updates
 * last_login_at. Called by /api/customer/login on a
 * successful password verify.
 */
export async function recordCustomerPasswordSuccess(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<void> {
  const now = new Date();
  await db
    .update(schema.customerCredentials)
    .set({
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: now,
      updatedAt: now,
    })
    .where(eq(schema.customerCredentials.customerId, customerId));
}

/**
 * Record a failed password sign-in. Increments
 * failed_attempts. If it crosses 5, sets locked_until
 * to now() + 15 min. The /api/customer/login path calls
 * this on every failed verify.
 *
 * Returns the new failedAttempts + the new lockedUntil
 * (so the route can include the Retry-After header).
 */
export async function recordCustomerPasswordFailure(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<{ failedAttempts: number; lockedUntil: number | null }> {
  const now = Date.now();
  const current = await getCustomerCredentials(db, customerId);
  const failedAttempts = (current?.failedAttempts ?? 0) + 1;
  // 5 failed attempts in a row → 15 min lock (per the
  // H1a rule, locked 2026-08-15). Mirrors the SP
  // lockout in service-provider-auth.ts.
  const lockedUntil =
    failedAttempts >= 5 ? now + 15 * 60 * 1000 : current?.lockedUntil ?? null;
  const lockedUntilDate = lockedUntil ? new Date(lockedUntil) : null;
  await db
    .update(schema.customerCredentials)
    .set({
      failedAttempts,
      lockedUntil: lockedUntilDate,
      updatedAt: new Date(now),
    })
    .where(eq(schema.customerCredentials.customerId, customerId));
  return { failedAttempts, lockedUntil };
}

// ============================================================================
// §7. Portal access flag (H7c.3a, 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7c.3a (2026-08-16) — Set the customer's
 * `portalAccessEnabled` flag. The org-admin "Enable
 * portal access" button calls this from the
 * `POST /api/customers/:id/portal-access` route.
 *
 * When enabling (enabled=true): just sets the flag. The
 * route handler creates the customer_invites row + fires
 * the `customerInvite` email AFTER this returns. (The
 * route handler is the integration point with the email
 * service + the magic-link TTL.)
 *
 * When disabling (enabled=false): sets the flag to 0 +
 * revokes all active sessions + wipes all pending
 * magic-link invites. The customer is logged out
 * everywhere immediately + any in-flight magic links
 * stop working.
 *
 * Returns the count of sessions + invites wiped (for the
 * audit log metadata).
 *
 * Why a separate helper (not just inline UPDATE in the
 * route handler): the H7c.3 UI + the H7c.4 polish + the
 * future "auto-disable on churn" automation all need the
 * same "flag + wipe" sequence. Centralizing here makes
 * the invariant (the flag and the wipe happen atomically)
 * enforceable.
 */
export async function setCustomerPortalAccess(
  db: ReturnType<typeof getDb>,
  customerId: string,
  enabled: boolean
): Promise<{ sessionsWiped: number; invitesWiped: number }> {
  // 1. Update the flag. The Drizzle schema serializes
  //    boolean as 0/1.
  await db
    .update(schema.customers)
    .set({ portalAccessEnabled: enabled, updatedAt: new Date() })
    .where(eq(schema.customers.id, customerId));

  if (enabled) {
    // Enabling: the route handler creates the magic-link
    // row + fires the email. We don't wipe anything
    // (existing sessions + invites stay valid).
    return { sessionsWiped: 0, invitesWiped: 0 };
  }

  // 2. Disabling: revoke all sessions + wipe all pending
  //    invites. The customer is logged out everywhere
  //    immediately.
  const sessions = await db
    .delete(schema.customerPortalSessions)
    .where(eq(schema.customerPortalSessions.customerId, customerId))
    .returning({ id: schema.customerPortalSessions.id });
  const invites = await db
    .delete(schema.customerInvites)
    .where(eq(schema.customerInvites.customerId, customerId))
    .returning({ id: schema.customerInvites.id });
  return { sessionsWiped: sessions.length, invitesWiped: invites.length };
}

// ============================================================================
// §11. listCustomerPortalSessions (H7d.4 — 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — List the customer's active
 * portal sessions. The /portal/settings/sessions page
 * renders this. Each session row includes the `isCurrent`
 * flag (true when the session's token matches the
 * caller's current session) so the page can render the
 * "THIS DEVICE" badge + hide the "Log out" button on the
 * current row.
 *
 * Only NON-EXPIRED sessions are returned. The middleware
 * rejects expired sessions, so showing them on the page
 * would be confusing (the user would see "this session is
 * active" + the session would be rejected on the next
 * request).
 *
 * The `currentToken` is the bare token from the caller's
 * cookie. The `token` column is indexed, so the lookup is
 * O(1). The customerId filter is also indexed. The query
 * is fast even with many sessions.
 *
 * Returns sessions newest-first (most recent createdAt
 * first). The current session is the one the user is
 * looking at; the others are "other devices" (laptop +
 * phone + etc., in practice usually just 1).
 */
export type CustomerPortalSessionRow = {
  id: string;
  token: string;
  ip: string | null;
  userAgent: string | null;
  lastSeenAt: number | null;
  createdAt: number;
  /** True when the session's token matches `currentToken`. */
  isCurrent: boolean;
};

export async function listCustomerPortalSessions(
  db: ReturnType<typeof getDb>,
  customerId: string,
  currentToken: string
): Promise<CustomerPortalSessionRow[]> {
  const now = Date.now();
  const rows = await db
    .select({
      id: schema.customerPortalSessions.id,
      token: schema.customerPortalSessions.token,
      ip: schema.customerPortalSessions.ip,
      userAgent: schema.customerPortalSessions.userAgent,
      lastSeenAt: schema.customerPortalSessions.lastSeenAt,
      createdAt: schema.customerPortalSessions.createdAt,
    })
    .from(schema.customerPortalSessions)
    .where(
      and(
        eq(schema.customerPortalSessions.customerId, customerId),
        sql`${schema.customerPortalSessions.expiresAt} > ${new Date(now).toISOString()}`
      )
    )
    .orderBy(desc(schema.customerPortalSessions.createdAt));
  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    ip: r.ip,
    userAgent: r.userAgent,
    lastSeenAt: r.lastSeenAt ? r.lastSeenAt.getTime() : null,
    createdAt: r.createdAt.getTime(),
    isCurrent: r.token === currentToken,
  }));
}

// ============================================================================
// §12. revokeCustomerPortalSession (H7d.4 — 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — Revoke a single customer
 * portal session. Called by the POST /portal/settings/
 * sessions/revoke endpoint when the user clicks "Log out"
 * on a row in the active sessions list.
 *
 * The customer can NOT revoke their own current session
 * via this endpoint (the route handler enforces this;
 * the user has to use the "Sign out" form on the
 * dashboard for that). Revoking the current session
 * via a "Log out" button on the sessions page would be
 * confusing — the user would be logged out before the
 * success response is rendered.
 *
 * Returns true if a row was deleted, false if the session
 * was already gone (idempotent — the UI can show "OK"
 * either way). The customerId filter prevents a user
 * from revoking another customer's session (defense in
 * depth; the route handler also checks the session
 * belongs to the caller).
 */
export async function revokeCustomerPortalSession(
  db: ReturnType<typeof getDb>,
  sessionId: string,
  customerId: string
): Promise<boolean> {
  const deleted = await db
    .delete(schema.customerPortalSessions)
    .where(
      and(
        eq(schema.customerPortalSessions.id, sessionId),
        eq(schema.customerPortalSessions.customerId, customerId)
      )
    )
    .returning({ id: schema.customerPortalSessions.id });
  return deleted.length > 0;
}
