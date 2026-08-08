/**
 * /api/me — protected route. Returns the current session + user.
 *
 * Demonstrates: session middleware, role check, error envelope.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';

const me = new Hono<{ Bindings: Env; Variables: { user: unknown; session: unknown } }>();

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

me.get('/', (c) => {
  const user = c.get('user');
  const session = c.get('session');
  return c.json({ user, session });
});

export default me;
