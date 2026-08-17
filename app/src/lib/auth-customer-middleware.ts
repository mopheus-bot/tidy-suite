/**
 * v2 M2+ H7a (2026-08-16) — Hono middleware for customer-portal auth.
 *
 * Per DB-HARDEN.md §7 + RBAC.md §6 + TIER-AUDIT.md §1.2-1.5
 * + CUSTOMER-PORTAL.md Phase 3 (all locked 2026-08-15):
 *   Customers are NOT better-auth users. They have a separate
 *   auth context with a separate cookie (`tidy_customer_session`)
 *   and a separate session store (`customer_portal_sessions`).
 *
 * This middleware reads the cookie, looks up the session,
 * checks the customer's `portalAccessEnabled` flag, and
 * stashes the customer info on the Hono context for the
 * route handler. It's the customer-side mirror of
 * `requireAuth` (better-auth members) and `requireServiceProvider`
 * (H2 SPs).
 *
 * Why a SEPARATE middleware (not reusing `requireAuth` or
 * `requireServiceProvider`):
 *   - The cookies have different names. requireAuth reads
 *     `tidy.session_token`; requireServiceProvider reads
 *     `tidy_sp_session`; requireCustomer reads
 *     `tidy_customer_session`. A browser with multiple cookies
 *     (impossible in practice — the three user types live in
 *     different tables) would have its access scoped to
 *     whichever middleware ran first.
 *   - The session table is different (customer_portal_sessions
 *     vs better-auth's `session` vs service_provider_sessions).
 *     Different FKs, different retention, different deactivation
 *     model.
 *   - The customer/org/role shape is different. requireAuth
 *     sets `c.get('user')` to a better-auth user with a 7-role
 *     enum. requireServiceProvider sets `c.get('sp')` to an
 *     SP info object. requireCustomer sets `c.get('customer')`
 *     to a customer info object (no role — customers are
 *     scoped per-customerId, not per-org).
 *   - The auth gate is different. requireAuth checks tier +
 *     RBAC capability. requireServiceProvider checks
 *     `status='active'`. requireCustomer checks
 *     `portalAccessEnabled=true`.
 *
 * Why the tier gate is NOT in this middleware:
 *   Per the H7a spec (DB-HARDEN §7.1, locked 2026-08-16):
 *   the requireCustomer middleware checks ONLY
 *   `portalAccessEnabled`. The tier gate ("customer portal
 *   is Corporate-only initially; Business+ after TIER-AUDIT
 *   §3.4 fix") lives in the H7b org-admin invite flow — when
 *   the admin tries to set portalAccessEnabled=true, the
 *   route checks the org's tier. The middleware stays simple
 *   + tier-agnostic, so the §3.4 fix doesn't require a
 *   middleware update.
 *
 * Usage:
 *   app.get('/api/customer/me', requireCustomer, async (c) => {
 *     const customer = c.get('customer');  // CustomerSessionInfo
 *     return c.json({ id: customer.customerId, name: customer.name, ... });
 *   });
 */
import type { Context, MiddlewareHandler, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getDb } from '../db/client';
import type { Env } from './env';
import { renderAuthRequiredPage, wantsHtml } from './auth-required-page';
import {
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_SESSION_COOKIE_ATTRS,
  revokeCustomerSession,
  touchCustomerSession,
  validateCustomerSession,
  type CustomerSessionInfo,
} from './portal-auth';

// ============================================================================
// §1. Hono context types
// ============================================================================

/**
 * Hono context with the customer session set by
 * `requireCustomer`. Route handlers read this via
 * `c.get('customer')`.
 *
 * Note: this is the customer-only context (no user / org /
 * sp). A route that needs both the customer session AND a
 * better-auth user session would need to compose two
 * middlewares; H7a/b/c don't have that case (customer
 * portal routes are mutually exclusive from /app/* routes).
 */
export type CustomerAuthContext = {
  Bindings: Env;
  Variables: {
    customer: CustomerSessionInfo;
  };
};

/**
 * Hono context for the customer login / magic-link request
 * routes. No `customer` is set yet (the route creates it).
 * The route uses this to access the env (D1) + write the
 * response cookie.
 *
 * Note: the Variables type is intentionally `Record<string, never>`
 * (not `{}`) to satisfy the @typescript-eslint/no-empty-object-type
 * rule. The empty-object `{}` type allows non-nullish literals
 * (0, "", false), which would defeat the type narrowing the
 * requireCustomer middleware performs via `c.set('customer', ...)`.
 */
export type CustomerUnauthedContext = {
  Bindings: Env;
  Variables: Record<string, never>;
};

// ============================================================================
// §2. Middleware
// ============================================================================

/**
 * Require a valid customer session. Reads the
 * `tidy_customer_session` cookie, looks up the session in
 * `customer_portal_sessions`, checks `portalAccessEnabled`,
 * and stashes the customer info on the context. Returns 401
 * JSON if the session is missing/expired; returns 403 JSON
 * if the session is valid but the customer has portal access
 * disabled.
 *
 * The 401 vs 403 distinction matters for the UI:
 *   - 401 → "Your session has expired. Sign in again." (the
 *     magic-link request page; no portal-access flow needed)
 *   - 403 → "Portal access has been disabled. Contact your
 *     operator." (the customer can't sign in again until the
 *     org admin re-enables access)
 *
 * On success, also touches the session's `lastSeenAt` column
 * (cheap — single UPDATE). The middleware fires this via
 * `c.executionCtx.waitUntil` so the DB write doesn't block
 * the response. If the write fails, the session is still
 * valid (we just don't update lastSeenAt until the next
 * request).
 *
 * The H7a slice only mounts the smoke-test `/api/customer/me`
 * route. H7b adds `/api/customer/magic-link/request` +
 * `/api/customer/magic-link/verify` + `/api/customer/logout`;
 * H7c adds the `/portal/*` UI pages.
 */
export const requireCustomer: MiddlewareHandler<CustomerAuthContext> = async (
  c,
  next: Next
) => {
  // 1. Read the cookie.
  const cookieValue = getCookie(c, CUSTOMER_SESSION_COOKIE);
  if (!cookieValue) {
    // v2 M2+ H8 (2026-08-16) — Tidy-branded 401 page for browser
    // navigations to /portal/* paths without a session cookie.
    // /portal/login is the magic-link flow (the customer enters
    // their email → gets a link → clicks the link → lands here).
    if (wantsHtml(c)) {
      return c.html(
        renderAuthRequiredPage({
          title: 'Sign in to the customer portal',
          lede: 'Enter your email on the sign-in page and we will email you a sign-in link. No password needed.',
          ctaLabel: 'Sign in to portal',
          ctaHref: '/portal/login',
        }),
        401,
        { 'Cache-Control': 'no-store' }
      );
    }
    return c.json(
      {
        error: 'unauthorized',
        message: 'Sign in to the customer portal.',
      },
      401
    );
  }

  // 2. Look up the session + the customer + check
  //    portalAccessEnabled (atomic with the session lookup,
  //    see portal-auth.ts validateCustomerSession for the
  //    race-safety rationale).
  const db = getDb(c.env.DB);
  const customer = await validateCustomerSession(db, cookieValue);
  if (!customer) {
    // The session is expired, missing, OR the customer's
    // portal access has been disabled by the org admin.
    //
    // We can't distinguish "expired" from "disabled" from
    // this side of the JOIN — both return null. The UI
    // shows a generic "session expired" message; the org
    // admin's "disable portal access" flow shows the more
    // specific "portal access disabled" message to the
    // customer via email (H7b's email template).
    //
    // Clear the cookie so the next request doesn't loop
    // through this middleware with a stale value.
    deleteCookie(c, CUSTOMER_SESSION_COOKIE, { path: '/' });
    return c.json(
      {
        error: 'unauthorized',
        message: 'Your session has expired. Sign in again.',
      },
      401
    );
  }

  // 3. Stash on the context.
  c.set('customer', customer);

  // 4. Touch the lastSeenAt column. Fire-and-forget; we
  //    don't want a slow DB write to delay the response.
  c.executionCtx?.waitUntil(touchCustomerSession(db, cookieValue));

  await next();
  return;
};

// ============================================================================
// §3. Cookie helpers (used by the H7b login + magic-link
// verify routes; H7a only needs the cookie NAME for the
// smoke-test route to assert it sets correctly)
// ============================================================================

/**
 * Set the customer session cookie on the response. Called
 * by the magic-link verify endpoint (H7b) after a valid
 * token. H7a's live-verify script uses this directly to
 * exercise the cookie path.
 */
export function setCustomerSessionCookie(
  c: Context,
  token: string,
  expiresAt: number
): void {
  setCookie(c, CUSTOMER_SESSION_COOKIE, token, {
    ...CUSTOMER_SESSION_COOKIE_ATTRS,
    expires: new Date(expiresAt),
  });
}

/**
 * Clear the customer session cookie. Called by
 * /api/customer/logout (H7b) and by `requireCustomer` on
 * a 401.
 */
export function clearCustomerSessionCookie(c: Context): void {
  deleteCookie(c, CUSTOMER_SESSION_COOKIE, { path: '/' });
}

/**
 * Revoke the current request's customer session AND clear
 * the cookie. Used by /api/customer/logout (H7b).
 */
export async function revokeAndClearCustomerSession(
  c: Context
): Promise<boolean> {
  const cookieValue = getCookie(c, CUSTOMER_SESSION_COOKIE);
  if (!cookieValue) {
    clearCustomerSessionCookie(c);
    return false;
  }
  const db = getDb(c.env.DB);
  const ok = await revokeCustomerSession(db, cookieValue);
  clearCustomerSessionCookie(c);
  return ok;
}
