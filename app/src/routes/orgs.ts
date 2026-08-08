/**
 * /api/orgs — Organization management.
 *
 * v0.1 surface:
 *   GET  /api/orgs         — list orgs the current user is a member of
 *   GET  /api/orgs/active  — get the user's current active org (defaults to first)
 *   POST /api/orgs         — create a new org (caller becomes owner)
 *
 * v0.2 surface (week 3+): invites, role changes, multi-org switching via cookie.
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';

function generateId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

const orgs = new Hono<{ Bindings: Env; Variables: { user: { id: string; email: string; name: string } } }>();

// Auth middleware: every orgs route requires a session.
orgs.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  c.set('user', session.user as { id: string; email: string; name: string });
  await next();
});

// GET /api/orgs — list orgs the user is a member of.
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
    .where(eq(schema.members.userId, user.id));

  return c.json({ orgs: rows });
});

// GET /api/orgs/active — get the user's "active" org.
// v0.1: defaults to the first org the user is a member of (typically the
// auto-created one on signup). v0.2: use a cookie to let the user pick.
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
    .limit(1);

  if (rows.length === 0) {
    return c.json({ error: 'no_org', message: 'User has no organization. POST /api/orgs to create one.' }, 404);
  }
  return c.json({ org: rows[0] });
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

  return c.json({ org: { id: orgId, name, role: 'owner', createdAt: now } }, 201);
});

export default orgs;
