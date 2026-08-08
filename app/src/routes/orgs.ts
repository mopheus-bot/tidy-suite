/**
 * /api/orgs — Organization management.
 *
 * v0.7 surface:
 *   GET  /api/orgs         — list orgs the current user is a member of.
 *                            Marks the active one (from cookie) with
 *                            `isActive: true` so the switcher can show it.
 *   GET  /api/orgs/active  — get the user's current active org (cookie-
 *                            driven, falls back to first membership).
 *   POST /api/orgs         — create a new org (caller becomes owner).
 *   POST /api/orgs/switch  — change the active org. Sets the
 *                            `tidy_active_org` cookie and returns the
 *                            new active org. Membership is verified.
 */
import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { getCookie, setCookie } from 'hono/cookie';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { ACTIVE_ORG_COOKIE, type SessionUser } from '../lib/auth-middleware';

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

const orgs = new Hono<{ Bindings: Env; Variables: { user: SessionUser } }>();

// Auth middleware: every orgs route requires a session.
orgs.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('user', session.user as SessionUser);
  await next();
});

// GET /api/orgs — list orgs the user is a member of, with `isActive` marker.
orgs.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
      createdAt: schema.organizations.createdAt,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  // isActive honors the cookie first, then falls back to the first row.
  const activeId = cookieOrgId && rows.some((r) => r.id === cookieOrgId)
    ? cookieOrgId
    : (rows[0]?.id ?? null);

  return c.json({
    orgs: rows.map((r) => ({ ...r, isActive: r.id === activeId })),
  });
});

// GET /api/orgs/active — get the user's "active" org.
// v0.7: cookie-driven, falls back to the first membership.
orgs.get('/active', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
      createdAt: schema.organizations.createdAt,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  if (rows.length === 0) {
    return c.json({ error: 'no_org', message: 'User has no organization. POST /api/orgs to create one.' }, 404);
  }

  const cookieOrgId = getCookie(c, ACTIVE_ORG_COOKIE);
  let active = cookieOrgId ? rows.find((r) => r.id === cookieOrgId) : undefined;
  if (!active) active = rows[0];

  // Make the choice sticky. If the cookie wasn't set or pointed somewhere
  // stale, set it now so the next request reads the right org.
  if (active && getCookie(c, ACTIVE_ORG_COOKIE) !== active.id) {
    setCookie(c, ACTIVE_ORG_COOKIE, active.id, {
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
      sameSite: 'Lax',
      httpOnly: true,
    });
  }

  return c.json({ org: active });
});

// POST /api/orgs/switch — change the active org.
// Body: { orgId: string }. Verifies membership, sets the cookie.
orgs.post('/switch', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const body = (await c.req.json().catch(() => ({}))) as { orgId?: string };
  const orgId = typeof body.orgId === 'string' ? body.orgId.trim() : '';
  if (!orgId) {
    return c.json({ error: 'invalid_orgId', message: 'orgId is required.' }, 400);
  }

  // Verify the user is a member of the target org.
  const rows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      role: schema.members.role,
    })
    .from(schema.members)
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.userId, user.id))
    .orderBy(asc(schema.organizations.createdAt));

  const target = rows.find((r) => r.id === orgId);
  if (!target) {
    return c.json({ error: 'not_a_member', message: 'You are not a member of that organization.' }, 403);
  }

  setCookie(c, ACTIVE_ORG_COOKIE, target.id, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'Lax',
    httpOnly: true,
  });

  return c.json({ ok: true, org: target });
});

// POST /api/orgs — create a new org (caller becomes owner).
orgs.post('/', async (c) => {
  const db = getDb(c.env.DB);
  const user = c.get('user');

  const body = (await c.req.json().catch(() => ({}))) as { name?: string };
  const name = (body.name ?? `${user.name}'s Cleaning Co.`).trim().slice(0, 100);
  if (!name) {
    return c.json({ error: 'invalid_name', message: 'Organization name is required.' }, 400);
  }

  const orgId = generateId();
  const memberId = generateId();
  const now = new Date();

  await db.insert(schema.organizations).values({
    id: orgId,
    name,
    createdBy: user.id,
    settings: { source: 'user_created' },
    createdAt: now,
    updatedAt: now,
  });

  await db.insert(schema.members).values({
    id: memberId,
    orgId,
    userId: user.id,
    role: 'owner',
    acceptedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  // Make the freshly created org the active one.
  setCookie(c, ACTIVE_ORG_COOKIE, orgId, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'Lax',
    httpOnly: true,
  });

  return c.json({ org: { id: orgId, name, role: 'owner', createdAt: now } }, 201);
});

export default orgs;
