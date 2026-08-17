/**
 * v2 M2+ H5.1 (2026-08-17) — SSE endpoint for realtime.
 *
 * v2 M2+ H5.7.3 (2026-08-17) — Extended to accept SP +
 *   customer session cookies (not just office sessions).
 *   The endpoint is the single source of truth for "who
 *   can connect to the realtime stream for org X". The
 *   auth model is "any of the 3 session types" — office
 *   (better-auth), SP (tidy_sp_session), or customer
 *   (tidy_customer_session). The DO doesn't care about
 *   the user type — it just fans out events for the
 *   org. The userType is forwarded in the URL so the
 *   DO + any future audit log can distinguish the user
 *   type. Per DB-HARDEN.md §5.10 + §5.25.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the route is the public-facing
 * surface for the SSE stream. The Worker:
 *   1. Runs auth (any of the 3 session types).
 *   2. Resolves the orgId + userId from the session.
 *   3. Forwards the request to the OrgRealtimeDO with
 *      the orgId + userId + userType in the URL.
 *   4. Returns the DO's Response (the SSE stream).
 *
 * The auth check is the load-bearing piece: the DO
 * trusts the orgId + userId in the URL because the
 * only path to it is via this route, which has
 * verified the session.
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, eq } from 'drizzle-orm';
import { getCookie } from 'hono/cookie';
import { createAuth } from '../lib/auth';
import type { AppContext } from '../lib/auth-middleware';
import {
  SP_SESSION_COOKIE,
  lookupSpSession,
  type SpSessionInfo,
} from '../lib/service-provider-auth';
import {
  CUSTOMER_SESSION_COOKIE,
  validateCustomerSession,
  type CustomerSessionInfo,
} from '../lib/portal-auth';
import type { Env } from '../lib/env';

const apiRealtime = new Hono<{ Bindings: Env; Variables: AppContext['Variables'] }>();

// We don't apply requireAuth globally — the H5.7.3
// update accepts office, SP, AND customer sessions.
// The /stream handler does the auth resolution itself
// (try each session type in order). The MFA gate is
// only enforced for office users (the SP + customer
// portals don't have an MFA surface — the customer
// uses a magic-link auth, the SP is invited by the
// org admin).

/**
 * Try to resolve the session for any of the 3 supported
 * session types: office (better-auth), SP
 * (tidy_sp_session), or customer (tidy_customer_session).
 * Returns null if no valid session is found.
 */
type ResolvedSession = {
  userType: 'office' | 'sp' | 'customer';
  userId: string;
  orgId: string;
};

async function resolveSession(c: any): Promise<ResolvedSession | null> {
  const db = getDb(c.env.DB);

  // 1. Office session (better-auth). We do the lookup
  //    inline here (rather than running the requireAuth
  //    middleware) because the full middleware returns
  //    401 on no session — we want a graceful fallback
  //    to SP/customer auth.
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    if (session?.user) {
      // The user is authed via better-auth. The userId
      // is the better-auth user.id. The orgId is the
      // active org — the `tidy_active_org` cookie (if
      // set + the user is a member of that org) or the
      // first org the user is a member of. This matches
      // the requireAuth middleware's `resolveActiveOrg`
      // behavior (the same org the user's /app topbar
      // shows). Without this, the SSE would stream
      // events for a different org than the one the
      // user is viewing.
      const userId = (session.user as { id: string }).id;
      const activeOrgId = getCookie(c, 'tidy_active_org');
      if (activeOrgId) {
        const activeMember = await db
          .select({ orgId: schema.members.orgId })
          .from(schema.members)
          .where(
            and(
              eq(schema.members.userId, userId),
              eq(schema.members.orgId, activeOrgId)
            )
          )
          .limit(1);
        if (activeMember.length > 0) {
          return { userType: 'office', userId, orgId: activeMember[0]!.orgId };
        }
      }
      // No active org cookie (or the user is no longer
      // a member of the active org) — fall through to
      // the first org the user is a member of.
      const memberRows = await db
        .select({ orgId: schema.members.orgId })
        .from(schema.members)
        .where(eq(schema.members.userId, userId))
        .limit(1);
      if (memberRows.length > 0) {
        return { userType: 'office', userId, orgId: memberRows[0]!.orgId };
      }
    }
  } catch {
    // better-auth lookup failed (corrupt cookie, DB
    // error, etc.) — fall through to SP/customer auth.
  }

  // 2. SP session (tidy_sp_session). The SP middleware
  //    looks up the session in service_provider_sessions
  //    + verifies the SP is active. We do the lookup
  //    inline here (rather than running the full
  //    requireServiceProvider middleware) because the
  //    full middleware redirects to an HTML page on
  //    failure — we want a JSON 401.
  const spCookie = getCookie(c, SP_SESSION_COOKIE);
  if (spCookie) {
    const sp: SpSessionInfo | null = await lookupSpSession(db, spCookie);
    if (sp && sp.status === 'active') {
      return { userType: 'sp', userId: sp.spId, orgId: sp.orgId };
    }
  }

  // 3. Customer session (tidy_customer_session). The
  //    customer middleware looks up the session in
  //    customer_sessions + verifies portal access is
  //    enabled. Same inline-lookup rationale as the SP.
  const customerCookie = getCookie(c, CUSTOMER_SESSION_COOKIE);
  if (customerCookie) {
    const customer: CustomerSessionInfo | null = await validateCustomerSession(db, customerCookie);
    if (customer && customer.portalAccessEnabled) {
      return { userType: 'customer', userId: customer.customerId, orgId: customer.orgId };
    }
  }

  return null;
}

/**
 * Defensive membership re-check. For office users,
 * verify the user is still a member of the org
 * (re-checking defeats a race where membership was
 * revoked between the cookie read and the SSE
 * connect). For SP + customer, the lookupSpSession /
 * validateCustomerSession already did the check
 * (they join to the service_providers / customers
 * tables and verify status / portalAccessEnabled).
 * We re-verify the orgId is still valid for the
 * SP / customer as well (defensive — in case the
 * org was deleted while the session was active).
 */
async function verifyOrgMembership(db: ReturnType<typeof getDb>, session: ResolvedSession): Promise<boolean> {
  if (session.userType === 'office') {
    const memberRows = await db
      .select({ role: schema.members.role })
      .from(schema.members)
      .where(
        and(eq(schema.members.orgId, session.orgId), eq(schema.members.userId, session.userId))
      )
      .limit(1);
    return memberRows.length > 0;
  }
  if (session.userType === 'sp') {
    // The service_providers.orgId is the canonical
    // source. Re-verify it matches the session's
    // orgId (defensive — in case the org was changed
    // or deleted while the session was active).
    const spRows = await db
      .select({ orgId: schema.serviceProviders.orgId })
      .from(schema.serviceProviders)
      .where(eq(schema.serviceProviders.id, session.userId))
      .limit(1);
    return spRows.length > 0 && spRows[0]?.orgId === session.orgId;
  }
  // customer
  const customerRows = await db
    .select({ orgId: schema.customers.orgId, portalAccessEnabled: schema.customers.portalAccessEnabled })
    .from(schema.customers)
    .where(eq(schema.customers.id, session.userId))
    .limit(1);
  const customerRow = customerRows[0];
  return (
    customerRow !== undefined &&
    customerRow.orgId === session.orgId &&
    customerRow.portalAccessEnabled
  );
}

/**
 * GET /api/realtime/stream
 *
 * Forward the SSE request to the OrgRealtimeDO. The
 * DO returns a text/event-stream Response; we pass
 * that Response back to the client.
 *
 * The orgId comes from the resolved session (any of
 * the 3 session types). The userId is the session's
 * user identifier (better-auth user.id for office,
 * service_providers.id for SP, customers.id for
 * customer). The userType is forwarded in the URL
 * so the DO can distinguish the user type (for
 * future audit log work — the DO doesn't currently
 * act on it).
 */
apiRealtime.get('/stream', async (c) => {
  const session = await resolveSession(c);
  if (!session) {
    return c.json({ error: 'unauthorized' }, 401);
  }

  const db = getDb(c.env.DB);
  const isValid = await verifyOrgMembership(db, session);
  if (!isValid) {
    return c.json(
      {
        error: 'sso_stale_membership',
        message:
          'Your session is no longer valid. Sign in again to refresh.',
      },
      403
    );
  }

  // Forward to the DO. The DO is keyed by
  // `org-{orgId}` (per the §5.3 architecture).
  // The /stream path on the DO is the SSE
  // registration endpoint.
  const doId = c.env.ORG_REALTIME.idFromName(`org-${session.orgId}`);
  const stub = c.env.ORG_REALTIME.get(doId);
  const doUrl = new URL('https://do/stream');
  doUrl.searchParams.set('orgId', session.orgId);
  doUrl.searchParams.set('userId', session.userId);
  doUrl.searchParams.set('userType', session.userType);
  // We don't forward the request body (it's a GET,
  // no body). We pass the method + URL only.
  const doRes = await stub.fetch(doUrl.toString(), {
    method: 'GET',
    headers: {
      'x-tidy-user-id': session.userId,
      'x-tidy-org-id': session.orgId,
      'x-tidy-user-type': session.userType,
    },
  });

  // The DO returns the SSE Response. Forward it
  // as-is. We don't want to buffer the response
  // (Hono + the Workers runtime handle streaming
  // automatically when we return a Response with a
  // ReadableStream body).
  return doRes;
});

export default apiRealtime;
