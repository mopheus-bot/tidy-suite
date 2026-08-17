/**
 * v2 M2+ H2b (2026-08-16) — Hono middleware for SP auth.
 *
 * Per DB-HARDEN.md §2.4 (H2 spec, locked 2026-08-15):
 *   Service Providers are NOT better-auth users. They have
 *   a separate auth context with a separate cookie
 *   (`tidy_sp_session`) and a separate session store
 *   (`service_provider_sessions`).
 *
 * This middleware reads the cookie, looks up the session,
 * checks the SP status, and stashes the SP info on the
 * Hono context for the route handler. It's the SP-side
 * mirror of `requireAuth` from `auth-middleware.ts`.
 *
 * Why a SEPARATE middleware (not reusing `requireAuth`):
 *   - The cookies have different names. requireAuth reads
 *     `tidy.session_token`; requireServiceProvider reads
 *     `tidy_sp_session`. A browser with both cookies (which
 *     is impossible in practice — an SP can't be a Tidy
 *     org user and vice versa, since the SP table is
 *     separate) would have its access scoped to whichever
 *     middleware ran first.
 *   - The session table is different (service_provider_sessions
 *     vs better-auth's session). Different FKs, different
 *     retention, different deactivation model.
 *   - The org/role shape is different. requireAuth sets
 *     `c.get('org')` to a `ActiveOrg` with a `role` field
 *     (the 7-role enum from H0). requireServiceProvider
 *     sets `c.get('sp')` to a SP info object (no role —
 *     SPs are scoped per-job, not per-org).
 *   - The auth gate is different. requireAuth checks
 *     tier (Pro+ gate) + RBAC capability; requireServiceProvider
 *     checks `status='active'`.
 *
 * Usage:
 *   app.get('/api/sp/me', requireServiceProvider, async (c) => {
 *     const sp = c.get('sp');  // SpSessionInfo
 *     return c.json({ id: sp.spId, name: sp.name, ... });
 *   });
 */
import type { Context, MiddlewareHandler, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { setCookie, deleteCookie } from 'hono/cookie';
import { getDb } from '../db/client';
import type { Env } from './env';
import { renderAuthRequiredPage, wantsHtml } from './auth-required-page';
import {
  extractSpSessionToken,
  lookupSpSession,
  touchSpSession,
  revokeSpSession,
  SP_SESSION_COOKIE,
  SP_SESSION_COOKIE_ATTRS,
  type SpSessionInfo,
} from './service-provider-auth';

// ============================================================================
// §1. Hono context type
// ============================================================================

/**
 * Hono context with the SP session set by
 * `requireServiceProvider`. Route handlers read this via
 * `c.get('sp')`.
 *
 * Note: this is the SP-only context (no user / org). A
 * route that needs both the SP session AND the better-auth
 * user session would need to compose two middlewares; H2b
 * doesn't have that case (SP routes are mutually exclusive
 * from user routes).
 */
export type SpAuthContext = {
  Bindings: Env;
  Variables: {
    sp: SpSessionInfo;
  };
};

/**
 * Hono context for the SP login route. No `sp` is set yet
 * (the route creates it). The route uses this to access
 * the env (D1) + write the response cookie.
 */
export type SpUnauthedContext = {
  Bindings: Env;
  /**
   * `Record<string, never>` (not `{}`) satisfies the
   * `@typescript-eslint/no-empty-object-type` rule. `{}`
   * is the same as `unknown` in TS — it allows any
   * non-nullish value, including literals like 0 and "".
   * The intent here is "this context has NO variables";
   * `Record<string, never>` is the strict form.
   * Mirrors the `CustomerUnauthedContext` pattern in
   * `auth-customer-middleware.ts:99`.
   */
  Variables: Record<string, never>;
};

/**
 * Require a valid SP session. Reads the `tidy_sp_session`
 * cookie, looks up the session in `service_provider_sessions`,
 * checks the SP status, and stashes the SP info on the
 * context. Returns 401 JSON if any check fails.
 *
 * On success, also touches the session's `last_active_at`
 * column (cheap — single UPDATE). The /app/sp dashboard
 * uses this to render "5 min ago" on the session list.
 */
export const requireServiceProvider: MiddlewareHandler<SpAuthContext> = async (
  c,
  next: Next
) => {
  // 1. Read the cookie.
  const cookieValue = getCookie(c, SP_SESSION_COOKIE);
  if (!cookieValue) {
    // v2 M2+ H8 (2026-08-16) — Tidy-branded 401 page for browser
    // navigations to /app/sp* without a session cookie. SPs don't
    // have a public sign-in page; they're invited by the org
    // admin. The CTA points to /app/sp-onboard with no token —
    // the page renders a "you need an invite" message in v1.
    // A future H2b.1 follow-up will ship a proper SP sign-in
    // page (see DB-HARDEN.md §2.5 future-work notes).
    if (wantsHtml(c)) {
      return c.html(
        renderAuthRequiredPage({
          title: 'Sign in to view your jobs',
          lede: 'Service providers are invited by their org admin. Ask your admin to send you a new invite link, then sign in here.',
          ctaLabel: 'Enter invite code',
          ctaHref: '/app/sp-onboard',
        }),
        401,
        { 'Cache-Control': 'no-store' }
      );
    }
    return c.json(
      { error: 'unauthorized', message: 'Sign in first.' },
      401
    );
  }

  // 2. Look up the session + the SP.
  const db = getDb(c.env.DB);
  const sp = await lookupSpSession(db, cookieValue);
  if (!sp) {
    // Session is expired, missing, or the SP is deactivated.
    // Clear the cookie so the next request doesn't loop
    // through this middleware with a stale value.
    deleteCookie(c, SP_SESSION_COOKIE, { path: '/' });
    if (wantsHtml(c)) {
      return c.html(
        renderAuthRequiredPage({
          title: 'Your session has expired',
          lede: 'Sign in again to continue. If you were deactivated by your org admin, ask them to send a new invite.',
          ctaLabel: 'Enter invite code',
          ctaHref: '/app/sp-onboard',
        }),
        401,
        { 'Cache-Control': 'no-store' }
      );
    }
    return c.json(
      { error: 'unauthorized', message: 'Your session has expired. Sign in again.' },
      401
    );
  }

  // 3. Stash on the context.
  c.set('sp', sp);

  // 4. Touch the last_active_at column. Fire-and-forget;
  // we don't want a slow DB write to delay the response.
  // The middleware returns the response immediately; the
  // touch happens in the background. If it fails, the
  // session is still valid (we just don't update the
  // last_active_at until the next request).
  //
  // v2 M2+ H2f.1 hotfix (2026-08-16) — c.executionCtx is
  // a Hono GETTER that THROWS "This context has no
  // ExecutionContext" when the context doesn't have one
  // (e.g. when called via spAuth.fetch() in the H2f.1 page
  // wrapper). The `?.` operator doesn't help because the
  // getter throws instead of returning undefined. The
  // fix: try/catch and fall back to a no-op stub. The
  // touch is best-effort anyway (the session is still
  // valid if it fails) — losing the touch update for
  // spAuth.fetch() calls is acceptable.
  try {
    c.executionCtx.waitUntil(touchSpSession(db, cookieValue));
  } catch {
    // No ExecutionContext (called via spAuth.fetch from
    // a page handler). The touch update is skipped; the
    // session still works, the last_active_at just
    // doesn't get refreshed for this request.
  }

  await next();
  return;
};

/**
 * Set the SP session cookie on the response. Called by
 * the /api/sp/login route after a successful sign-in.
 *
 * Mirrors the H1a `setSignedCookie` pattern (better-auth
 * uses HMAC; we don't need signing because the token
 * itself is 256 bits of entropy).
 */
export function setSpSessionCookie(
  c: Context,
  token: string,
  expiresAt: number
): void {
  setCookie(c, SP_SESSION_COOKIE, token, {
    ...SP_SESSION_COOKIE_ATTRS,
    expires: new Date(expiresAt),
  });
}

/**
 * Clear the SP session cookie. Called by /api/sp/logout
 * and by `requireServiceProvider` on a 401.
 */
export function clearSpSessionCookie(c: Context): void {
  deleteCookie(c, SP_SESSION_COOKIE, { path: '/' });
}

/**
 * Revoke the current request's SP session AND clear the
 * cookie. Used by /api/sp/logout.
 */
export async function revokeAndClearSpSession(c: Context): Promise<boolean> {
  const cookieValue = getCookie(c, SP_SESSION_COOKIE);
  if (!cookieValue) {
    clearSpSessionCookie(c);
    return false;
  }
  const db = getDb(c.env.DB);
  const ok = await revokeSpSession(db, cookieValue);
  clearSpSessionCookie(c);
  return ok;
}
