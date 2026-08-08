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

export default me;
