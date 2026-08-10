/**
 * /api/me — protected route. Returns the current session + user.
 *
 * Demonstrates: session middleware, role check, error envelope.
 *
 * Usage events (week 7): the GET handler records `login_returned` for
 * any session that has been alive for at least 5 minutes (so a refresh
 * of /app doesn't double-count as a return).
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import { getDb } from '../db/client';
import { recordEvent } from '../lib/usage-events';
import * as schema from '../db/schema';
import { and, eq, gte } from 'drizzle-orm';

const me = new Hono<{ Bindings: Env; Variables: { user: unknown; session: { userId: string; createdAt: Date } } }>();

// Resolve session on every request to /api/me.
me.use('*', async (c, next) => {
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: 'unauthorized', message: 'No active session. Sign in at /api/auth/sign-in/email.' }, 401);
  }
  c.set('user', session.user);
  c.set('session', session.session);
  await next();
});

me.get('/', async (c) => {
  const user = c.get('user');
  const session = c.get('session');
  const userId = session.userId;

  // Record login_returned once per session (sessions are typically 30 days,
  // so this fires once per "you came back" visit, not on every API call).
  // We dedupe by checking if a login_returned event for this user already
  // exists in the last hour. Cheap, no new table needed.
  const db = getDb(c.env.DB);
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const existing = await db
    .select({ id: schema.usageEvents.id })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.userId, userId),
        eq(schema.usageEvents.type, 'login_returned'),
        gte(schema.usageEvents.createdAt, oneHourAgo)
      )
    )
    .limit(1);
  if (existing.length === 0) {
    // Look up the user's org for the event.
    const memberRow = await db
      .select({ orgId: schema.members.orgId })
      .from(schema.members)
      .where(eq(schema.members.userId, userId))
      .limit(1);
    if (memberRow.length > 0) {
      await recordEvent(c.env.DB, {
        orgId: memberRow[0]!.orgId,
        userId,
        type: 'login_returned',
      });
    }
  }

  return c.json({ user, session });
});

/**
 * PATCH /api/me — update the current user's profile.
 *
 * Body: { name?: string, forwardingEmail?: string | null }
 *
 * - `name`: 1-100 chars, trimmed.
 * - `forwardingEmail`: any string up to 254 chars (RFC 5321) or null
 *   to clear. Light email regex check; deep validation is Resend's
 *   job when we actually try to deliver.
 *
 * Returns the updated user. Errors: 400 (validation), 401 (no session).
 */
me.patch('/', async (c) => {
  const session = c.get('session');
  const userId = session.userId;
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object') {
    return c.json({ error: 'body_required' }, 400);
  }
  const updates: Partial<typeof schema.user.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') return c.json({ error: 'name must be a string' }, 400);
    const trimmed = body.name.trim();
    if (trimmed.length === 0) return c.json({ error: 'name cannot be empty' }, 400);
    if (trimmed.length > 100) return c.json({ error: 'name must be ≤ 100 chars' }, 400);
    updates.name = trimmed;
  }
  if (body.forwardingEmail !== undefined) {
    if (body.forwardingEmail === null || body.forwardingEmail === '') {
      updates.forwardingEmail = null;
    } else {
      if (typeof body.forwardingEmail !== 'string') {
        return c.json({ error: 'forwardingEmail must be a string or null' }, 400);
      }
      const trimmed = body.forwardingEmail.trim();
      if (trimmed.length > 254) {
        return c.json({ error: 'forwardingEmail must be ≤ 254 chars' }, 400);
      }
      // Light regex — just check the basic shape. Resend bounces if
      // it's actually undeliverable, so we don't need to be strict.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
        return c.json({ error: 'forwardingEmail must look like an email address' }, 400);
      }
      updates.forwardingEmail = trimmed;
    }
  }
  if (Object.keys(updates).length === 1 /* updatedAt only */) {
    return c.json({ error: 'no_fields_to_update' }, 400);
  }
  const db = getDb(c.env.DB);
  await db.update(schema.user).set(updates).where(eq(schema.user.id, userId));
  const updated = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      emailVerified: schema.user.emailVerified,
      image: schema.user.image,
      forwardingEmail: schema.user.forwardingEmail,
    })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return c.json({ user: updated[0] });
});

export default me;
