/**
 * Auth routes — mounts better-auth's catch-all handler at /api/auth/*.
 *
 * better-auth handles: signin, signup, signout, session, oauth callback, etc.
 * It sets cookies via the standard Set-Cookie header and stores sessions in D1.
 *
 * Per-request: we create a new better-auth instance with the request's D1 binding.
 * This is the standard pattern for better-auth on Cloudflare Workers.
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';

const auth = new Hono<{ Bindings: Env }>();

// Catch-all for /api/auth/*. better-auth's handler returns the right Response.
auth.all('/*', (c) => {
  const ba = createAuth(c.env);
  return ba.handler(c.req.raw);
});

export default auth;
