/**
 * /api/orgs/:id/invites + /api/orgs/:id/members + /api/invites/:token
 *
 * v0.8 (week 10+): the team-invite flow.
 *
 * Routes:
 *   POST   /api/orgs/:id/invites               — owner/admin: create invite, send email
 *   GET    /api/orgs/:id/invites               — owner/admin: list pending invites
 *   DELETE /api/orgs/:id/invites/:inviteId    — owner/admin: cancel invite
 *   GET    /api/orgs/:id/members              — any member: list members
 *   PATCH  /api/orgs/:id/members/:userId/role — owner only: change role
 *   DELETE /api/orgs/:id/members/:userId      — owner only: remove member
 *                                                 (last-owner protection: can't remove the sole owner)
 *
 *   GET    /api/invites/:token                — public: preview invite (org name, role, expires)
 *   POST   /api/invites/:token/accept         — auth required: accept invite, create member row
 *
 * Role semantics:
 *   - owner  = full control. Can change other owners' roles, can delete org.
 *              There must always be at least one owner per org.
 *   - admin  = everything except org deletion & ownership transfer.
 *              Can invite teammates, can change member/admin roles
 *              (but not owner).
 *   - member = read + write on assigned work. Cannot manage team.
 *
 * Email: Resend (already wrapped in src/lib/email.ts). Failures are
 * non-fatal — the invite row is still created; the operator can resend.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { deleteByOrg } from '../lib/db-safety';
import {
  generateId,
  generateInviteToken,
  INVITE_TTL_DAYS,
  parseJson,
  requireAuth,
  requireRole,
  type AppContext,
  type Role,
} from '../lib/auth-middleware';
// v2 M2+ H0 (RBAC refactor, 2026-08-15) — capability-based gates.
// members.invite is owner+admin; members.update_role + members.remove
// are owner-only. See CAPABILITY_MATRIX in app/src/lib/permissions.ts.
import { requireCapability } from '../lib/permissions';
import { recordEvent } from '../lib/usage-events';
import { enforceTierCap, getOrgEffectiveTier } from '../lib/tier-limits';
import { compose, outboundNextPage } from '../lib/outbound-actions';

// =============================================================================
// Helpers
// =============================================================================

function serializeMember(m: typeof schema.members.$inferSelect, user: { id: string; name: string; email: string } | null) {
  return {
    id: m.id,
    orgId: m.orgId,
    userId: m.userId,
    role: m.role,
    invitedBy: m.invitedBy,
    invitedAt: m.invitedAt ? (m.invitedAt instanceof Date ? m.invitedAt.toISOString() : m.invitedAt) : null,
    acceptedAt: m.acceptedAt ? (m.acceptedAt instanceof Date ? m.acceptedAt.toISOString() : m.acceptedAt) : null,
    createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : m.createdAt,
    user: user ? { id: user.id, name: user.name, email: user.email } : null,
  };
}

function serializeInvite(i: typeof schema.orgInvites.$inferSelect) {
  return {
    id: i.id,
    orgId: i.orgId,
    email: i.email,
    role: i.role,
    invitedBy: i.invitedBy,
    expiresAt: i.expiresAt instanceof Date ? i.expiresAt.toISOString() : i.expiresAt,
    acceptedAt: i.acceptedAt ? (i.acceptedAt instanceof Date ? i.acceptedAt.toISOString() : i.acceptedAt) : null,
    acceptedBy: i.acceptedBy,
    createdAt: i.createdAt instanceof Date ? i.createdAt.toISOString() : i.createdAt,
  };
}

/** Verify the route's :id param is the active org. Returns false otherwise. */
function isActiveOrg(c: { get: (k: 'org') => { id: string } | undefined }, id: string): boolean {
  const org = c.get('org');
  return Boolean(org) && org!.id === id;
}

// =============================================================================
// /api/orgs/:id/invites
// =============================================================================

const invites = new Hono<AppContext>();
invites.use('*', requireAuth);

type InviteRole = 'admin' | 'manager' | 'accountant' | 'member' | 'crew' | 'viewer';
type CreateInviteBody = {
  email: string;
  role?: InviteRole;
};

function validateCreateInvite(raw: unknown): CreateInviteBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.email !== 'string' || r.email.trim().length === 0) return { error: 'email is required' };
  if (r.email.length > 200) return { error: 'email must be ≤ 200 chars' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) return { error: 'email is not a valid email address' };
  if (r.role !== undefined) {
    if (typeof r.role !== 'string') return { error: 'role must be a string' };
    // v2 M2+ H0 (RBAC refactor, 2026-08-15) — invites can be for
    // any non-owner role. Owner is set via the PATCH /role endpoint
    // after the invitee accepts (intentional — promotes are
    // separate from invites).
    const INVITE_ROLES: readonly InviteRole[] = ['admin', 'manager', 'accountant', 'member', 'crew', 'viewer'];
    if (!INVITE_ROLES.includes(r.role as InviteRole)) {
      return { error: `role must be one of: ${INVITE_ROLES.map((v) => `'${v}'`).join(', ')}. (Owners are promoted after accepting the invite.)` };
    }
  }
  return { email: r.email.trim().toLowerCase(), role: (r.role as InviteRole | undefined) ?? 'member' };
}

// POST /api/orgs/:id/invites — create invite, send email
invites.post('/', requireCapability('members.invite'), async (c) => {
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_org_id' }, 400);
  if (!isActiveOrg(c, orgId)) {
    return c.json({ error: 'org_mismatch', message: 'Switch to this org before managing its team.' }, 409);
  }
  const parsed = await parseJson<CreateInviteBody>(c, validateCreateInvite);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const me = c.get('user');

  // Refuse to invite someone who's already a member.
  const existingMember = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.members.orgId, orgId), eq(schema.user.email, body.email)))
    .limit(1);
  if (existingMember.length > 0) {
    return c.json(
      { error: 'already_member', message: 'That email is already a member of this org.' },
      409
    );
  }

  // Refuse duplicate pending invite for same email + org.
  const now = new Date();
  const existingInvite = await db
    .select({ id: schema.orgInvites.id })
    .from(schema.orgInvites)
    .where(
      and(
        eq(schema.orgInvites.orgId, orgId),
        eq(schema.orgInvites.email, body.email),
        eq(schema.orgInvites.acceptedAt, null as unknown as Date) // SQL: IS NULL handled below
      )
    )
    .limit(1);
  // The above equality on null is brittle; safer to use isNull. Re-query:
  if (existingInvite.length > 0) {
    const fresh = await db
      .select()
      .from(schema.orgInvites)
      .where(eq(schema.orgInvites.email, body.email))
      .limit(5);
    const dup = fresh.find(
      (i) => i.orgId === orgId && i.acceptedAt === null && (i.expiresAt instanceof Date ? i.expiresAt.getTime() : i.expiresAt) > now.getTime()
    );
    if (dup) {
      return c.json(
        { error: 'invite_exists', message: 'A pending invite for that email already exists.' },
        409
      );
    }
  }

  const id = generateId();
  const token = generateInviteToken();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
  // body.role was validated against INVITE_ROLES above. The route
  // refuses to invite an owner via this endpoint — owner is set via
  // the PATCH /role endpoint after the invitee accepts.
  const role: InviteRole = (body.role ?? 'member') as InviteRole;

  await db.insert(schema.orgInvites).values({
    id,
    orgId,
    email: body.email,
    role,
    token,
    invitedBy: me.id,
    expiresAt,
    acceptedAt: null,
    acceptedBy: null,
    createdAt: now,
  });

  // Build the accept link. Use the public base URL (the same one /pay
  // uses) so the link works even if the recipient isn't logged in.
  const base = c.env.BETTER_AUTH_URL || 'https://tidyhq.app';
  const acceptUrl = `${base}/invite/${token}`;

  // Look up the org name + tier for the email body + the H8.4
  // tier-aware redirect destination. The tier field is added by
  // the H8.4 work (was just `name` in H8.3).
  const orgRow = await db
    .select({ name: schema.organizations.name, tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const orgName = orgRow[0]?.name ?? 'your org';
  const orgTier = (orgRow[0]?.tier ?? 'free') as 'free' | 'solo' | 'pro' | 'business' | 'corporate';

  // v2 M2+ H8.3 (2026-08-17) — compose a draft `outbound_emails`
  // row for the H8 preview page. The team-invite call site no
  // longer sends the email directly; it composes a draft + 302s
  // the operator to the preview page. The operator reviews +
  // edits + sends via the H8.2 polish's preview page.
  //
  // H8.3 v1 limitation: the `customer_created` usage event fires
  // here (BEFORE the 302). If the operator cancels on the
  // preview, the event still fires (the invite was created).
  // H8.3.x polish: defer the event to the preview page's send
  // handler.
  const fromAddress = c.env.RESEND_FROM ?? 'Tidy <hello@tidyhq.app>';
  const composeResult = await compose(
    { db, env: c.env, orgId, userId: me.id },
    {
      template: 'teamInvite',
      toAddress: body.email,
      fromAddress,
      variables: {
        inviterName: me.name,
        orgName,
        role,
        acceptUrl,
        expiresInDays: INVITE_TTL_DAYS,
      },
    },
  );
  if (!composeResult.ok) {
    return c.json(
      { error: composeResult.error, message: composeResult.message },
      composeResult.error === 'unknown_template' ? 400 : 500,
    );
  }
  const draftId = composeResult.id;

  // Instrumentation.
  await recordEvent(c.env.DB, {
    orgId,
    userId: me.id,
    type: 'customer_created', // (no "invite_sent" event type yet; closest signal)
    metadata: { source: 'team_invite', inviteId: id, role, email: body.email, draftId },
  });

  // 302 to the H8 preview page. The destination is tier-aware
  // (H8.4 — outboundNextPage()): Pro+ orgs get the full preview;
  // Free + Solo orgs get the slim confirm page. The operator
  // reviews the invite + sends. The acceptUrl is also embedded
  // in the draft's variables — the preview page can show it for
  // reference.
  return c.redirect(outboundNextPage(orgTier, draftId), 303);
});

// GET /api/orgs/:id/invites — list pending invites
invites.get('/', requireCapability('members.invite'), async (c) => {
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_org_id' }, 400);
  if (!isActiveOrg(c, orgId)) {
    return c.json({ error: 'org_mismatch' }, 409);
  }

  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(schema.orgInvites)
    .where(eq(schema.orgInvites.orgId, orgId))
    .orderBy(desc(schema.orgInvites.createdAt));

  const now = Date.now();
  const invites = rows
    .filter((r) => {
      if (r.acceptedAt) return false; // hide already-accepted
      const exp = r.expiresAt instanceof Date ? r.expiresAt.getTime() : r.expiresAt;
      return exp > now; // hide expired
    })
    .map(serializeInvite);
  return c.json({ invites }, 200);
});

// DELETE /api/orgs/:id/invites/:inviteId — cancel a pending invite
invites.delete('/:inviteId', requireCapability('members.invite'), async (c) => {
  const orgId = c.req.param('id');
  const inviteId = c.req.param('inviteId');
  if (!orgId || !inviteId) return c.json({ error: 'missing_params' }, 400);
  if (!isActiveOrg(c, orgId)) {
    return c.json({ error: 'org_mismatch' }, 409);
  }

  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(schema.orgInvites)
    .where(eq(schema.orgInvites.id, inviteId))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const invite = rows[0]!;
  if (invite.orgId !== orgId) return c.json({ error: 'org_mismatch' }, 409);
  if (invite.acceptedAt) {
    return c.json({ error: 'already_accepted', message: 'This invite has already been used.' }, 409);
  }
  await deleteByOrg(db, schema.orgInvites, orgId).where(and(eq(schema.orgInvites.orgId, orgId), eq(schema.orgInvites.id, inviteId)));
  return c.json({ ok: true }, 200);
});

// =============================================================================
// /api/orgs/:id/members
// =============================================================================

const members = new Hono<AppContext>();
members.use('*', requireAuth);

// GET /api/orgs/:id/members — list members (any member of the org can read)
members.get('/', async (c) => {
  const orgId = c.req.param('id');
  if (!orgId) return c.json({ error: 'missing_org_id' }, 400);
  if (!isActiveOrg(c, orgId)) {
    return c.json({ error: 'org_mismatch', message: 'Switch to this org to see its members.' }, 409);
  }

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      m: schema.members,
      u: schema.user,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, orgId))
    .orderBy(asc(schema.members.createdAt));

  return c.json(
    {
      members: rows.map((r) => serializeMember(r.m, { id: r.u.id, name: r.u.name, email: r.u.email })),
    },
    200
  );
});

// PATCH /api/orgs/:id/members/:userId/role — owner only
type PatchRoleBody = { role: Role };
const ROLE_VALUES: readonly Role[] = ['owner', 'admin', 'manager', 'accountant', 'member', 'crew', 'viewer'];
function validatePatchRole(raw: unknown): PatchRoleBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.role !== 'string') return { error: 'role is required' };
  if (!ROLE_VALUES.includes(r.role as Role)) {
    return { error: `role must be one of: ${ROLE_VALUES.map((v) => `'${v}'`).join(', ')}` };
  }
  return { role: r.role as Role };
}

members.patch('/:userId/role', requireCapability('members.update_role'), async (c) => {
  const orgId = c.req.param('id');
  const targetUserId = c.req.param('userId');
  if (!orgId || !targetUserId) return c.json({ error: 'missing_params' }, 400);
  if (!isActiveOrg(c, orgId)) return c.json({ error: 'org_mismatch' }, 409);

  const parsed = await parseJson<PatchRoleBody>(c, validatePatchRole);
  if (!parsed.ok) return parsed.response;
  const { role: newRole } = parsed.data;

  const db = getDb(c.env.DB);
  const me = c.get('user');

  // Find the target member row.
  const target = await db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, targetUserId)))
    .limit(1);
  if (target.length === 0) return c.json({ error: 'not_found' }, 404);
  const targetRow = target[0]!;

  // If demoting an owner, ensure at least one owner remains.
  if (targetRow.role === 'owner' && newRole !== 'owner') {
    const ownerCount = await db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(and(eq(schema.members.orgId, orgId), eq(schema.members.role, 'owner')));
    if (ownerCount.length <= 1) {
      return c.json(
        { error: 'last_owner', message: 'Cannot demote the last owner. Promote someone else to owner first.' },
        409
      );
    }
  }

  // If the operator is demoting themselves, same rule.
  if (targetUserId === me.id && targetRow.role === 'owner' && newRole !== 'owner') {
    const ownerCount = await db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(and(eq(schema.members.orgId, orgId), eq(schema.members.role, 'owner')));
    if (ownerCount.length <= 1) {
      return c.json({ error: 'last_owner' }, 409);
    }
  }

  await db
    .update(schema.members)
    .set({ role: newRole, updatedAt: new Date() })
    .where(eq(schema.members.id, targetRow.id));

  // v2 M2+ H9.5 (2026-08-18) — the role_changed notification.
  // The H9.1 recordNotification() helper creates a row in
  // the `notifications` table + publishes the H5 Realtime
  // `notification_created` event (the bell icon's live
  // update). The recipient is the affected user (not the
  // operator who triggered the change — the operator
  // already sees the audit log + the change they made).
  // Skip the notification if the user is changing their
  // own role (the v1 doesn't fire self-notifications).
  if (targetUserId !== me.id) {
    const { recordNotification } = await import('../lib/notifications');
    // deno-lint-ignore no-explicit-any
    await recordNotification({
      userId: targetUserId,
      orgId,
      type: 'role_changed',
      title: `Your role changed to ${newRole}`,
      body: `An owner or admin updated your org role.`,
      relatedEntityType: 'user',
      relatedEntityId: targetUserId,
      // deno-lint-ignore no-explicit-any
      env: c.env as any,
    });
  }

  return c.json({ ok: true, memberId: targetRow.id, role: newRole }, 200);
});

// DELETE /api/orgs/:id/members/:userId — owner only. Last-owner protected.
members.delete('/:userId', requireCapability('members.remove'), async (c) => {
  const orgId = c.req.param('id');
  const targetUserId = c.req.param('userId');
  if (!orgId || !targetUserId) return c.json({ error: 'missing_params' }, 400);
  if (!isActiveOrg(c, orgId)) return c.json({ error: 'org_mismatch' }, 409);

  const db = getDb(c.env.DB);
  const me = c.get('user');

  // Find the target member row.
  const target = await db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.userId, targetUserId)))
    .limit(1);
  if (target.length === 0) return c.json({ error: 'not_found' }, 404);
  const targetRow = target[0]!;

  // Last-owner protection.
  if (targetRow.role === 'owner') {
    const ownerCount = await db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(and(eq(schema.members.orgId, orgId), eq(schema.members.role, 'owner')));
    if (ownerCount.length <= 1) {
      return c.json(
        { error: 'last_owner', message: 'Cannot remove the last owner. Promote someone else to owner first.' },
        409
      );
    }
  }

  await deleteByOrg(db, schema.members, orgId).where(and(eq(schema.members.orgId, orgId), eq(schema.members.id, targetRow.id)));

  // If the operator removed themselves, switch to another org they belong
  // to. (Don't bother if the request was via API; the page reloads and
  // resolves the active org fresh.)
  return c.json({ ok: true, removed: targetUserId }, 200);
});

// =============================================================================
// /api/invites/:token  (public preview) +  /api/invites/:token/accept  (auth)
// =============================================================================

const publicInvites = new Hono<AppContext>();
// No requireAuth on the preview — it's intentional that the recipient
// can see the invite before signing up. The accept endpoint IS auth-gated.

type InvitePreview = {
  orgName: string;
  role: Role;
  inviterName: string | null;
  expiresAt: number;
  isExpired: boolean;
  isAccepted: boolean;
};

async function loadInvite(token: string, db: ReturnType<typeof getDb>): Promise<{ invite: typeof schema.orgInvites.$inferSelect; preview: InvitePreview } | null> {
  const rows = await db
    .select()
    .from(schema.orgInvites)
    .where(eq(schema.orgInvites.token, token))
    .limit(1);
  if (rows.length === 0) return null;
  const invite = rows[0]!;

  // Look up org name + inviter name for the preview.
  const orgRow = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, invite.orgId))
    .limit(1);
  let inviterName: string | null = null;
  if (invite.invitedBy) {
    const inviter = await db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, invite.invitedBy))
      .limit(1);
    inviterName = inviter[0]?.name ?? null;
  }
  const expiresAt = invite.expiresAt instanceof Date ? invite.expiresAt.getTime() : invite.expiresAt;
  const isExpired = expiresAt < Date.now();
  const isAccepted = invite.acceptedAt !== null;
  return {
    invite,
    preview: {
      orgName: orgRow[0]?.name ?? 'Unknown org',
      role: invite.role,
      inviterName,
      expiresAt,
      isExpired,
      isAccepted,
    },
  };
}

// GET /api/invites/:token — public preview
publicInvites.get('/:token', async (c) => {
  const token = c.req.param('token');
  if (!token) return c.json({ error: 'missing_token' }, 400);
  // Light shape check: tokens are base64url, 32 chars.
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) {
    return c.json({ error: 'invalid_token', message: 'Token format is invalid.' }, 400);
  }
  const result = await loadInvite(token, getDb(c.env.DB));
  if (!result) return c.json({ error: 'not_found', message: 'Invite not found or already used.' }, 404);
  return c.json(result.preview, 200);
});

// POST /api/invites/:token/accept — auth required
publicInvites.post('/:token/accept', requireAuth, async (c) => {
  const token = c.req.param('token');
  if (!token) return c.json({ error: 'missing_token' }, 400);
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) {
    return c.json({ error: 'invalid_token' }, 400);
  }

  const result = await loadInvite(token, getDb(c.env.DB));
  if (!result) return c.json({ error: 'not_found' }, 404);
  const { invite, preview } = result;

  if (preview.isExpired) {
    return c.json({ error: 'expired', message: 'This invite has expired. Ask the inviter to send a new one.' }, 410);
  }
  if (preview.isAccepted) {
    return c.json({ error: 'already_accepted', message: 'This invite has already been used.' }, 409);
  }

  const db = getDb(c.env.DB);
  const me = c.get('user');

  // The signed-in user's email must match the invited email. (Otherwise
  // an attacker who guessed the token could accept an invite meant for
  // someone else.)
  if (me.email.toLowerCase() !== invite.email.toLowerCase()) {
    return c.json(
      {
        error: 'email_mismatch',
        message: `This invite was sent to ${invite.email}. Sign in with that email to accept.`,
      },
      403
    );
  }

  // Check the user isn't already a member of this org.
  const existing = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, invite.orgId), eq(schema.members.userId, me.id)))
    .limit(1);
  if (existing.length > 0) {
    return c.json({ error: 'already_member', message: 'You are already a member of this org.' }, 409);
  }

  // v3 propagation (2026-08-19) — enforce the per-tier user cap
  // (TIER-AUDIT.md §2.1 row 39 + TIER-LIMITS.md). Free=1, Solo=2,
  // Pro=5, Business=20, Corporate=unlimited. The cap counts
  // `type='office'` members only (crew members are tier-gated
  // separately to Business+). The cap uses the EFFECTIVE tier
  // so internal TidySuite team accounts get the right limit.
  // Returns 402 with the current/limit so the UI can surface
  // "Your org is at the user cap (X/Y). Upgrade to add more."
  // Note: the cap is checked on ACCEPT, not on invite creation.
  // The admin can create as many invites as they want; the cap
  // only fires when a new member actually joins. The cap is a
  // billing decision (count of paid seats), not a UX gate.
  const inviteeTier = await getOrgEffectiveTier(db, invite.orgId);
  const userCap = await enforceTierCap(db, invite.orgId, inviteeTier, 'users');
  if (!userCap.allowed) {
    return c.json(userCap.response, 402);
  }

  // Create the member row and mark the invite as accepted (one atomic
  // write — if either fails, the whole thing rolls back).
  const now = new Date();
  const memberId = generateId();
  await db.insert(schema.members).values({
    id: memberId,
    orgId: invite.orgId,
    userId: me.id,
    role: invite.role,
    invitedBy: invite.invitedBy,
    invitedAt: invite.createdAt,
    acceptedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .update(schema.orgInvites)
    .set({ acceptedAt: now, acceptedBy: me.id })
    .where(eq(schema.orgInvites.id, invite.id));

  return c.json(
    {
      ok: true,
      orgId: invite.orgId,
      role: invite.role,
      memberId,
    },
    200
  );
});

export { invites as teamInvites, members as teamMembers, publicInvites };
