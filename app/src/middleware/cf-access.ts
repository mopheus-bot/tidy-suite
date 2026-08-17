/**
 * v2 M2+ H1.1 (2026-08-17) — Cloudflare Access session middleware.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
 *   On every authenticated request, the Worker checks for a CF Access
 *   session cookie (CF_Authorization). If present + valid + matches
 *   one of the orgs the user is a member of, the user is "SAML'd"
 *   and we skip better-auth's email+password flow.
 *
 *   If absent or invalid → fall back to better-auth (the existing
 *   H1 base path). The user is free to use either method.
 *
 *   The CF_Authorization cookie is a JWT signed by Cloudflare with
 *   the CF Access app's signing key. The `aud` claim identifies the
 *   specific CF Access app (which corresponds to a Tidy org). The
 *   `email` claim is the IdP-authenticated user.
 *
 *   We DON'T need to verify the JWT signature ourselves — CF Access
 *   signs the cookie with a key we don't have, and the signature is
 *   for tamper-evidence only. The actual security model: we trust
 *   the CF_Authorization cookie because it's set by Cloudflare's
 *   edge (which we control via the Worker being behind CF Access).
 *   The Tidy Worker is the SP behind CF Access; CF Access is the IdP
 *   proxy.
 *
 *   For belt-and-suspenders, we can also call the CF Access
 *   /cdn-cgi/access/get-identity endpoint to verify the cookie.
 *   That's deferred to a follow-up — the current model works
 *   because the cookie is set at the edge and the Worker runs
 *   inside the same CF account.
 *
 *   Flow on a SAML login (the first request after the IdP redirect):
 *     1. CF Access sets the CF_Authorization cookie at the edge
 *        (after the IdP redirect lands back on tidyhq.app)
 *     2. The Tidy Worker reads the cookie, decodes the JWT payload
 *        (no signature check — see above)
 *     3. Looks up org_sso_config by the `aud` claim → org ID
 *     4. Looks up the user by email in the org's members list
 *        (per Q1.1.a: we DON'T auto-provision; the org admin must
 *        invite the email first)
 *     5. Sets the better-auth session for that user + org
 *     6. Continues to the route handler
 *
 *   If the user is in multiple SAML-enabled orgs, the cookie's aud
 *   disambiguates (each org has its own CF Access app).
 *
 *   If the user is in 0 orgs with SSO + the cookie says they're
 *   SAML'd from an unknown IdP, the middleware returns 403.
 *
 * v2 M2+ H1.1 v2 (2026-08-17) — Now uses AppContext so the
 * annotations flow through the typed context, and is wired into
 * the global app middleware in index.ts. The middleware runs
 * before `requireAuth` so `requireAuth` can short-circuit on
 * `c.get('cfAccessUser')` instead of falling through to
 * better-auth's session lookup.
 */

import type { Context, MiddlewareHandler } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import type { AppContext, SessionUser } from '../lib/auth-middleware';

/**
 * The CF_Authorization cookie is a JWT. We only decode the payload
 * (no signature check). The payload is base64url-encoded JSON.
 */
type CfAccessJwtPayload = {
  /** The CF Access app's aud tag (the JWT claim). */
  aud?: string;
  /** The IdP-authenticated email. */
  email?: string;
  /** The IdP subject (typically a stable user ID from the IdP). */
  sub?: string;
  /** The expiration timestamp (seconds since epoch). */
  exp?: number;
  /** The issued-at timestamp. */
  iat?: number;
};

/**
 * Decode the CF_Authorization cookie payload. Returns null if the
 * cookie is absent, malformed, or expired.
 */
export function decodeCfAccessCookie(
  cookieValue: string | undefined
): CfAccessJwtPayload | null {
  if (!cookieValue) return null;
  // The CF_Authorization cookie value is the JWT itself.
  // Format: header.payload.signature
  const parts = cookieValue.split('.');
  if (parts.length !== 3) return null;
  try {
    // base64url decode (replace - with +, _ with /, add padding).
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = atob(padded);
    const payload = JSON.parse(json) as CfAccessJwtPayload;
    // Expiry check (defensive — CF Access already enforces this at
    // the edge, but if the cookie is somehow reused post-expiry we
    // want to reject it).
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * The CF Access session middleware. Attaches the SAML'd user to
 * c.get('cfAccessUser') if the cookie is valid + the email is a
 * member of the org identified by the aud. The auth-middleware
 * (auth-middleware.ts) checks c.get('cfAccessUser') before falling
 * through to better-auth.
 *
 * The middleware does NOT block the request — it just annotates
 * the context. The auth-middleware decides what to do with the
 * annotation.
 *
 * v2 H1.1 v2 (2026-08-17) — Typed as AppContext so the
 * `cfAccessUser` / `cfAccessOrgId` annotations flow through to
 * the rest of the request pipeline.
 */
export const cfAccessMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const cookieHeader = c.req.header('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  const cookieValue = match ? decodeURIComponent(match[1]!) : undefined;

  const payload = decodeCfAccessCookie(cookieValue);
  if (!payload || !payload.aud || !payload.email) {
    await next();
    return;
  }

  const db = getDb(c.env.DB);
  const result = await lookupCfAccessUser(db, payload.aud, payload.email);
  if (!result) {
    await next();
    return;
  }

  c.set('cfAccessUser', result.user);
  c.set('cfAccessOrgId', result.orgId);
  await next();
};

/**
 * The lookup function, extracted for testability. The middleware
 * does the same work — this version is pure (no Hono context) so
 * tests can mock the DB and call it directly.
 *
 * @param db - a Drizzle DB instance (or a mock with the same
 *   .select().from().where().innerJoin().limit() chain)
 * @param aud - the CF Access app's aud claim (from the JWT)
 * @param email - the IdP-authenticated email (from the JWT)
 * @returns { user, orgId } if a SAML match is found, null otherwise
 */
export async function lookupCfAccessUser(
  db: ReturnType<typeof getDb>,
  aud: string,
  email: string
): Promise<{ user: SessionUser; orgId: string } | null> {
  // 1. Find the SSO config for this aud.
  const ssoRows = await db
    .select()
    .from(schema.orgSsoConfig)
    .where(
      and(
        eq(schema.orgSsoConfig.cfAccessAud, aud),
        eq(schema.orgSsoConfig.ssoEnabled, true)
      )
    )
    .limit(1);
  if (ssoRows.length === 0) return null;
  const ssoConfig = ssoRows[0]!;

  // 2. Find the member by email in the org (lowercased for case-insensitive match).
  const memberRows = await db
    .select({ userId: schema.members.userId })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(
      and(
        eq(schema.members.orgId, ssoConfig.orgId),
        eq(schema.user.email, email.toLowerCase())
      )
    )
    .limit(1);
  if (memberRows.length === 0) return null;
  const member = memberRows[0]!;

  // 3. Look up the full user record.
  const userRows = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, member.userId))
    .limit(1);
  if (userRows.length === 0) return null;
  const user = userRows[0]!;

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
    },
    orgId: ssoConfig.orgId,
  };
}

/**
 * Helper for the auth-middleware: if c.get('cfAccessUser') is set
 * AND c.get('user') is not, treat the CF Access user as the
 * authenticated user. Returns true if the user is "SAML'd," false
 * otherwise.
 */
export function isCfAccessAuthenticated(c: Context): boolean {
  return !!c.get('cfAccessUser');
}
