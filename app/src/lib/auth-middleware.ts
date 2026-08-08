/**
 * Auth + org middleware for protected routes.
 *
 * The pattern: every org-scoped route needs (1) a session, (2) the user's
 * active org. We resolve both once and stash them in Hono context so handlers
 * can just call `c.get('user')` and `c.get('org')`.
 *
 * v1 simplification: the "active org" is the user's first org (the one
 * auto-created on signup). v0.2+ will add a cookie-based active-org switcher.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { eq } from 'drizzle-orm';
import { createAuth } from './auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  image: string | null;
};

export type ActiveOrg = {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
};

export type AppContext = {
  Bindings: Env;
  Variables: {
    user: SessionUser;
    session: unknown;
    org: ActiveOrg;
  };
};

/**
 * Resolves the current session + active org, sets them on context.
 * Returns 401 if no session, 404 if user has no org (shouldn't happen post-signup).
 */
export const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  c.set('user', session.user as SessionUser);
  c.set('session', session.session);

  const db = getDb(c.env.DB);
  const user = c.get('user');
  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .limit(1);

  if (rows.length === 0) {
    return c.json(
      { error: 'no_org', message: 'User has no organization. POST /api/orgs to create one.' },
      404
    );
  }
  c.set('org', rows[0] as ActiveOrg);

  await next();
};

/**
 * Helper: parse JSON body with a typed shape. Returns { ok: true, data } or
 * { ok: false, response: a 400 JSON response }.
 */
export async function parseJson<T>(
  c: Context<AppContext>,
  validator: (raw: unknown) => T | { error: string }
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ error: 'invalid_json', message: 'Body must be valid JSON.' }, 400) };
  }
  const result = validator(raw);
  if (result && typeof result === 'object' && 'error' in result) {
    return {
      ok: false,
      response: c.json({ error: 'validation_failed', message: (result as { error: string }).error }, 400),
    };
  }
  return { ok: true, data: result as T };
}

/** Generate a short random ID. Sufficient for our needs (not security-sensitive). */
export function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}
