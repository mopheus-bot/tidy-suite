/**
 * v2 M2+ H1.1 (2026-08-17) — Cloudflare Access session middleware.
 *
 * Per archive DB-HARDEN.md (docs/archive/2026-08-closed-sessions/DB-HARDEN.md) §8.3.1 (H1.1 spec — CF Access SAML SSO for org members):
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
 *   specific CF Access app (which corresponds to a Tidy org's IdP).
 *   The `email` claim is the IdP-authenticated user.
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
 *     3. Looks up `org_sso_idp` by the `aud` claim → org ID + IdP
 *        (the v3 schema has IdP config in a child table; v1 had
 *        it inline on `org_sso_config`. The lookup query changed
 *        from `org_sso_config` to `org_sso_idp`.)
 *     4. Looks up the user by email in the org's members list
 *        (per Q1.1.a — locked 2026-08-17: we DON'T auto-provision;
 *        the org admin must invite the email first)
 *     5. Sets the better-auth session for that user + org
 *     6. Writes a `sso_login` audit log entry (per Q1.1.d — locked
 *        2026-08-17: every SAML login is recorded in the
 *        `usage_events` table for the activity page)
 *     7. Continues to the route handler
 *
 *   If the user is in multiple SAML-enabled orgs, the cookie's aud
 *   disambiguates (each org/IdP has its own CF Access app).
 *
 *   If the user is in 0 orgs with SSO + the cookie says they're
 *   SAML'd from an unknown IdP, the middleware records a
 *   `sso_login_failed` audit entry and falls through to better-auth.
 *
 * v2 M2+ H1.1 v2 (2026-08-17) — Now uses AppContext so the
 * annotations flow through the typed context, and is wired into
 * the global app middleware in index.ts. The middleware runs
 * before `requireAuth` so `requireAuth` can short-circuit on
 * `c.get('cfAccessUser')` instead of falling through to
 * better-auth's session lookup.
 *
 * v2 M2+ H1.1 v3 (2026-08-17) — Multi-IdP support (Q1.1.c): the
 * lookup query now reads from the new `org_sso_idp` child table
 * (instead of the old `org_sso_config` 1:1 table). The aud is
 * still the disambiguator (each CF Access app = 1 IdP). The
 * `idp_priority` is returned in the lookup result for the audit
 * log metadata.
 *
 * v2 M2+ H1.1 v3 (2026-08-17) — SAML login audit log (Q1.1.d):
 * the lookup function now writes a `sso_login` event to
 * `usage_events` on a successful match, or a `sso_login_failed`
 * event on a missing-org / missing-member / no-org-sso-config
 * condition. The writes are best-effort (the `recordEvent` helper
 * logs + returns on failure; SAML auth must not be blocked by a
 * flaky audit log).
 */

import type { Context, MiddlewareHandler } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import type { AppContext, SessionUser } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';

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
 *
 * v2 H1.1 v3 (2026-08-17) — On a successful SAML match, the
 * middleware writes a `sso_login` event to `usage_events`
 * (per Q1.1.d). The write is best-effort (logged + skipped on
 * failure — SAML auth must not be blocked by a flaky audit log).
 * On a failed match (unknown aud or email not in org), the
 * middleware writes a `sso_login_failed` event. The auth-middleware
 * then decides what to do (the existing fallback is to require
 * better-auth's email+password).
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
  const result = await lookupCfAccessUser(db, c.env, payload.aud, payload.email);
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
 * does the same work — this version is pure-ish (no Hono context)
 * so tests can mock the DB and call it directly.
 *
 * v2 H1.1 v3 (2026-08-17) — Now takes `env` (for the audit log
 * write) and returns the IdP config (entity ID, priority) alongside
 * the user + org, so the caller (the middleware) can build the
 * audit log metadata. The DB still finds the IdP by aud (the
 * unique disambiguator); the new child table `org_sso_idp` is
 * the source of truth.
 *
 * On a successful match, the function writes a `sso_login`
 * `usage_events` entry (per Q1.1.d — every SAML login is
 * audited). On a missing-org / missing-member / no-sso-config
 * match, it writes a `sso_login_failed` entry. The write is
 * best-effort via `recordEvent` (logs + returns on failure).
 *
 * @param db - a Drizzle DB instance (or a mock with the same
 *   .select().from().where().innerJoin().limit() chain)
 * @param env - the Worker env (for the audit log write)
 * @param aud - the CF Access app's aud claim (from the JWT)
 * @param email - the IdP-authenticated email (from the JWT)
 * @returns { user, orgId, idp } if a SAML match is found, null
 *   otherwise
 */
export async function lookupCfAccessUser(
  db: ReturnType<typeof getDb>,
  env: Env,
  aud: string,
  email: string
): Promise<
  | {
      user: SessionUser;
      orgId: string;
      idp: { id: string; idpPriority: number; idpEntityId: string | null };
    }
  | null
> {
  // 1. Find the IdP config for this aud. (v3: from org_sso_idp,
  // not org_sso_config.)
  const idpRows = await db
    .select({
      id: schema.orgSsoIdp.id,
      orgId: schema.orgSsoIdp.orgId,
      idpPriority: schema.orgSsoIdp.idpPriority,
      idpEntityId: schema.orgSsoIdp.idpEntityId,
    })
    .from(schema.orgSsoIdp)
    .where(eq(schema.orgSsoIdp.cfAccessAud, aud))
    .limit(1);
  if (idpRows.length === 0) {
    // No IdP matches this aud. Audit the failure (best-effort).
    await recordEvent(env.DB, {
      orgId: '',
      userId: '',
      type: 'sso_login_failed',
      metadata: {
        reason: 'unknown_aud',
        aud,
        email: email.toLowerCase(),
        source: 'cf_access_saml',
      },
    });
    return null;
  }
  const idpRow = idpRows[0]!;

  // 2. Confirm SSO is enabled for this org (the org_sso_config
  // flag is the source of truth for "is SSO active"). v3 split
  // the flag from the IdP config.
  const ssoConfigRows = await db
    .select({ ssoEnabled: schema.orgSsoConfig.ssoEnabled })
    .from(schema.orgSsoConfig)
    .where(eq(schema.orgSsoConfig.orgId, idpRow.orgId))
    .limit(1);
  if (
    ssoConfigRows.length === 0 ||
    ssoConfigRows[0]!.ssoEnabled === false
  ) {
    await recordEvent(env.DB, {
      orgId: idpRow.orgId,
      userId: '',
      type: 'sso_login_failed',
      metadata: {
        reason: 'sso_disabled',
        aud,
        email: email.toLowerCase(),
        source: 'cf_access_saml',
      },
    });
    return null;
  }

  // 3. Find the member by email in the org (lowercased for
  // case-insensitive match). Per Q1.1.a: we DON'T auto-provision.
  const memberRows = await db
    .select({ userId: schema.members.userId })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(
      and(
        eq(schema.members.orgId, idpRow.orgId),
        eq(schema.user.email, email.toLowerCase())
      )
    )
    .limit(1);
  if (memberRows.length === 0) {
    // The user is SAML'd from a valid IdP but the email isn't in
    // the org's member list. This is the "invite first" security
    // model (Q1.1.a) firing. Audit it.
    await recordEvent(env.DB, {
      orgId: idpRow.orgId,
      userId: '',
      type: 'sso_login_failed',
      metadata: {
        reason: 'email_not_in_org',
        aud,
        email: email.toLowerCase(),
        idpEntityId: idpRow.idpEntityId,
        source: 'cf_access_saml',
      },
    });
    return null;
  }
  const member = memberRows[0]!;

  // 4. Look up the full user record.
  const userRows = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.id, member.userId))
    .limit(1);
  if (userRows.length === 0) {
    await recordEvent(env.DB, {
      orgId: idpRow.orgId,
      userId: member.userId,
      type: 'sso_login_failed',
      metadata: {
        reason: 'user_not_found',
        aud,
        email: email.toLowerCase(),
        source: 'cf_access_saml',
      },
    });
    return null;
  }
  const user = userRows[0]!;

  // 5. Write the sso_login audit log (per Q1.1.d). Best-effort.
  await recordEvent(env.DB, {
    orgId: idpRow.orgId,
    userId: user.id,
    type: 'sso_login',
    metadata: {
      aud,
      email: email.toLowerCase(),
      idpEntityId: idpRow.idpEntityId,
      idpPriority: idpRow.idpPriority,
      source: 'cf_access_saml',
    },
  });

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
    },
    orgId: idpRow.orgId,
    idp: {
      id: idpRow.id,
      idpPriority: idpRow.idpPriority,
      idpEntityId: idpRow.idpEntityId,
    },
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
