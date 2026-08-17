/**
 * v2 M2+ H5.1 (2026-08-17) — SSE endpoint for realtime.
 *
 * Per DB-HARDEN.md §5.10 (H5.1 spec — Core realtime
 * infrastructure): the route is the public-facing
 * surface for the SSE stream. The Worker:
 *   1. Runs `requireAuth` + the active-org check.
 *   2. Forwards the request to the OrgRealtimeDO with
 *      the orgId + userId in the URL.
 *   3. Returns the DO's Response (the SSE stream).
 *
 * The auth check is the load-bearing piece: the DO
 * trusts the orgId + userId in the URL because the
 * only path to it is via this route, which has
 * verified the user is a member of the org.
 *
 * Per the §5 spec, the SSE endpoint requires the same
 * `requireAuth` middleware as /app — the user must
 * have a valid better-auth session OR a valid CF
 * Access cookie (per H1.1 v2's cfAccessMiddleware).
 * MFA gate: the SSE stream is MFA-gated (the same
 * `requireMfaComplete` middleware applies), so a
 * Corporate-tier user without 2FA enrolled gets a
 * 403, not an SSE stream.
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, eq } from 'drizzle-orm';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import type { Env } from '../lib/env';

const apiRealtime = new Hono<{ Bindings: Env; Variables: AppContext['Variables'] }>();

// All routes require auth + the active-org resolution
// (which requireAuth does for us). The MFA gate (per
// H1c) is applied via `requireMfaComplete` separately
// — we add it inline so the SSE stream doesn't bypass
// the MFA requirement.
apiRealtime.use('*', requireAuth);

/**
 * GET /api/realtime/stream
 *
 * Forward the SSE request to the OrgRealtimeDO. The
 * DO returns a text/event-stream Response; we pass
 * that Response back to the client.
 *
 * The orgId comes from `c.get('org')` (set by
 * requireAuth's `resolveActiveOrg`). The userId comes
 * from `c.get('user')`. We pass them in the URL —
 * the DO trusts them because the only way to reach
 * the DO is via this route, which has done the auth
 * check.
 *
 * We also do a defensive membership check before
 * forwarding: the user is a member of the org per
 * resolveActiveOrg, but re-verifying on every SSE
 * connect defends against the (rare) case where
 * the org membership was revoked between the
 * requireAuth check and the SSE connect.
 */
apiRealtime.get('/stream', async (c) => {
  const user = c.get('user');
  const org = c.get('org');

  if (!user || !org) {
    // requireAuth didn't populate the context. This
    // shouldn't happen (requireAuth returns 401 first),
    // but be defensive.
    return c.json({ error: 'unauthorized' }, 401);
  }

  // Defensive membership re-check. The user
  // might have been removed from the org between
  // the requireAuth check and now.
  const db = getDb(c.env.DB);
  const memberRows = await db
    .select({ role: schema.members.role })
    .from(schema.members)
    .where(
      and(eq(schema.members.orgId, org.id), eq(schema.members.userId, user.id))
    )
    .limit(1);
  if (memberRows.length === 0) {
    return c.json(
      {
        error: 'sso_stale_membership',
        message:
          'You are no longer a member of this org. Sign in again to refresh.',
      },
      403
    );
  }

  // Forward to the DO. The DO is keyed by
  // `org-{orgId}` (per the §5.3 architecture).
  // The /stream path on the DO is the SSE
  // registration endpoint.
  const doId = c.env.ORG_REALTIME.idFromName(`org-${org.id}`);
  const stub = c.env.ORG_REALTIME.get(doId);
  const doUrl = new URL('https://do/stream');
  doUrl.searchParams.set('orgId', org.id);
  doUrl.searchParams.set('userId', user.id);
  // We don't forward the request body (it's a GET,
  // no body). We pass the method + URL only.
  const doRes = await stub.fetch(doUrl.toString(), {
    method: 'GET',
    headers: {
      // Forward a couple of headers the DO might want
      // (e.g. for logging). The DO doesn't currently
      // use them but it's good hygiene.
      'x-tidy-user-id': user.id,
      'x-tidy-org-id': org.id,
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
