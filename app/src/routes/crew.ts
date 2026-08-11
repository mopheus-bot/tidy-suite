/**
 * /api/crew — M3 (V2-M3-SCHEDULING-TIMEKEEPING.md) crew-side endpoints.
 *
 * Routes:
 *   POST /api/crew/invite              — office owner/admin invites crew by email
 *                                         (corporate tier only). Pre-creates the
 *                                         user (no password) and the member row
 *                                         with `type = 'crew'`, then triggers
 *                                         better-auth's magic-link plugin to
 *                                         send the branded crew invite email.
 *   POST /api/crew/magic-link/request  — public, rate-limited. Crew requests
 *                                         a fresh sign-in link by email. Only
 *                                         sends to emails with an existing
 *                                         crew membership. Always returns 200
 *                                         (don't leak whether the email exists).
 *
 * Authentication: better-auth's magic-link plugin (configured in
 * src/lib/auth.ts). `disableSignUp: true` is the load-bearing flag —
 * random emails can't create accounts via the public magic-link
 * endpoint; the only way into the user table as a crew member is via
 * the office invite flow.
 *
 * Tier gating: the invite endpoint is corporate-only per the M3
 * spec (Q1/Q9). requireTier('corporate') returns 402 with the
 * upsell message if the org is below corporate. The
 * magic-link/request endpoint is public (crew may have lost the
 * invite), so no tier gate there.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  requireAuth,
  requireRole,
  requireTier,
  type AppContext,
} from '../lib/auth-middleware';
import { createAuth } from '../lib/auth';

// =============================================================================
// Validation
// =============================================================================

function validateEmail(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'email is required' };
  const e = raw.trim().toLowerCase();
  if (e.length === 0) return { error: 'email is required' };
  if (e.length > 200) return { error: 'email must be ≤ 200 chars' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return { error: 'email is not a valid email address' };
  return e;
}

// =============================================================================
// /api/crew  — single sub-app, auth applied per-route.
//
// Why one sub-app (not two mounted at /api/crew): Hono matches by
// path-prefix at the mount level. If we mount two sub-apps at the
// same prefix, the FIRST one wins the prefix match, and its
// `app.use('*', requireAuth)` middleware fires for every request —
// including the public /magic-link/request path. So we keep both
// routes in one sub-app and gate auth at the route level.
// =============================================================================

const crew = new Hono<AppContext>();

// POST /api/crew/invite — office owner/admin invites a crew member.
// Auth + role + tier are stacked middleware; they run in order and
// each can short-circuit with the appropriate error response.
crew.post('/invite', requireAuth, requireRole('owner', 'admin'), requireTier('corporate'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const emailResult = validateEmail(body?.email);
  if (typeof emailResult !== 'string') {
    return c.json({ error: 'invalid_email', message: emailResult.error }, 400);
  }
  const email = emailResult;

  const db = getDb(c.env.DB);

  // 1. Find or create the user. No password — the crew signs in
  // via the magic link. The user table doesn't have a `password`
  // column on `user`; the password is on `account` (better-auth
  // convention). We don't create an `account` row, so the user has
  // no password capability — they MUST use the magic link.
  const existingUser = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);

  let userId: string;
  if (existingUser.length > 0) {
    userId = existingUser[0]!.id;
  } else {
    userId = crypto.randomUUID().replace(/-/g, '');
    // Use the local part of the email as a placeholder name. The
    // crew member can change it on /app/crew/me in Task 4.
    const placeholderName = email.split('@')[0] || email;
    await db.insert(schema.user).values({
      id: userId,
      name: placeholderName,
      email,
      emailVerified: false,
      // image: null,
      // forwardingEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  // 2. Find or upgrade the member row.
  //
  // Three cases:
  //   (a) No member row for this user in this org → create with type=crew.
  //   (b) Existing member row with type=office → upgrade to type=crew
  //       (the office user is now also doing field work).
  //   (c) Existing member row already type=crew → no-op.
  //   (d) The same user is already a crew member of this org → no-op.
  //
  // The role stays 'member' for all crew — they're a member of the
  // org with type=crew, not an admin. The "type" is the
  // capability flag (office = full dashboard, crew = /app/crew).
  const existingMember = await db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.orgId, org.id), eq(schema.members.userId, userId)))
    .limit(1);

  if (existingMember.length === 0) {
    await db.insert(schema.members).values({
      id: crypto.randomUUID().replace(/-/g, ''),
      orgId: org.id,
      userId,
      role: 'member',
      type: 'crew',
      invitedBy: me.id,
      invitedAt: new Date(),
      acceptedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } else if (existingMember[0]!.type !== 'crew') {
    // Upgrade office → crew. (The opposite — crew → office — isn't
    // expected in the M3 flow; that's an admin-side change in a
    // future flow.)
    await db
      .update(schema.members)
      .set({ type: 'crew', updatedAt: new Date() })
      .where(eq(schema.members.id, existingMember[0]!.id));
  }

  // 3. Trigger the magic link. better-auth's plugin (configured in
  // src/lib/auth.ts) creates a verification row and calls our
  // sendMagicLink callback, which sends the branded crew invite
  // email. The `callbackURL` is where the user lands after verify.
  // /app/crew is built in Task 4 — for Task 2 it 404s, but the
  // magic link itself is fully wired.
  const auth = createAuth(c.env);
  try {
    await auth.api.signInMagicLink({
      body: { email, callbackURL: '/app/crew' },
      headers: c.req.raw.headers,
    });
  } catch (err) {
    // The verification row may or may not be in the DB depending on
    // when the plugin failed. Log and return a clear error so the
    // office can retry. The user + member rows are already in
    // place, so a retry doesn't duplicate work.
    console.error('Failed to trigger crew magic link', email, err);
    return c.json(
      { error: 'magic_link_failed', message: 'Failed to send the magic link email. Please retry.' },
      500
    );
  }

  return c.json(
    {
      ok: true,
      email,
      userId,
      orgId: org.id,
    },
    201
  );
});

// =============================================================================
// /api/crew/magic-link/request  (public, rate-limited)
// =============================================================================
//
// No requireAuth — the crew member is trying to GET a link so they
// can sign in. They have no session yet. better-auth's magic-link
// plugin has its own rate limit (default 5/60s) which is the right
// backstop; we add an app-layer check that the user is a known
// crew member to prevent abuse of the email pipeline.
//
// Body shape: { email: string }
// Always returns 200 (whether or not the email was actually sent),
// to avoid leaking which emails are crew members. The
// sendMagicLink callback in lib/auth.ts logs internally when it
// refuses to send to a non-crew user.

crew.post('/magic-link/request', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const emailResult = validateEmail(body?.email);
  if (typeof emailResult !== 'string') {
    return c.json({ error: 'invalid_email', message: emailResult.error }, 400);
  }
  const email = emailResult;

  const db = getDb(c.env.DB);
  // Verify the user has a crew membership. If not, return 200
  // anyway (don't leak) but don't send.
  const crewRow = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.user.email, email), eq(schema.members.type, 'crew')))
    .limit(1);

  if (crewRow.length === 0) {
    // No crew membership. Don't send. Don't reveal.
    return c.json({ ok: true }, 200);
  }

  const auth = createAuth(c.env);
  try {
    await auth.api.signInMagicLink({
      body: { email, callbackURL: '/app/crew' },
      headers: c.req.raw.headers,
    });
  } catch (err) {
    console.error('Failed to send crew magic link (request endpoint)', email, err);
    // Still return 200 to the client; the email is best-effort.
  }
  return c.json({ ok: true }, 200);
});

export { crew };
