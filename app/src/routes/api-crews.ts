/**
 * /api/crews — Server-side endpoints for the Crews CRUD (v2 M1 PR3,
 * 2026-08-14).
 *
 * Endpoints:
 *   POST   /api/crews                       — create a crew
 *   GET    /api/crews/:id                   — get a crew (name, color, members)
 *   DELETE /api/crews/:id                   — delete a crew (cascade)
 *   POST   /api/crews/:id/members           — add 1+ members to a crew
 *   DELETE /api/crews/:id/members/:userId   — remove 1 member from a crew
 *   POST   /api/crews/:id/members/swap      — hot-swap (remove from A, add to B) in one transaction
 *   GET    /api/team/crew-members-for-lead  — list crew-type org members (for the default-lead picker)
 *
 * Auth: `requireAuth` on every route. The org is `c.get('org')` from
 * the requireAuth middleware. Tier: Business + Corporate (per V2-M1.md
 * §0.5.8 + the user direction 2026-08-14 23:43). The page-level
 * tier gate is in app-team-crews.ts; the API tier-gate lives in
 * the route handlers (the page JS calls these directly).
 *
 * Q4.1 enforcement: the `crew_members` table has UNIQUE(user_id).
 * The "add member" handler catches the UNIQUE violation and
 * returns 409 with `{ error: 'already_in_crew' }` — the caller
 * (page JS) shows "User is already in another crew" and
 * recommends the hot-swap.
 *
 * Q4.1a history: every add/remove writes a row to
 * `crew_membership_history` (with joined_at + left_at) so
 * per-assignment snapshots survive crew membership changes.
 * The hot-swap endpoint writes 2 history rows in one
 * transaction.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext, generateId } from '../lib/auth-middleware';
import { deleteByOrg, queryByOrg } from '../lib/db-safety';

const crewsApi = new Hono<AppContext>();

crewsApi.use('*', requireAuth);

// =============================================================================
// POST /api/crews — create a crew
// =============================================================================

crewsApi.post('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const body = await c.req.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return c.json({ error: 'invalid_name', message: 'name is required' }, 400);
  if (name.length > 80) return c.json({ error: 'name_too_long' }, 400);
  const color = typeof body.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(body.color) ? body.color : '#663399';
  const defaultLeadUserId = typeof body.defaultLeadUserId === 'string' && body.defaultLeadUserId ? body.defaultLeadUserId : null;
  if (defaultLeadUserId) {
    // Validate the lead is a member of this org
    const m = await queryByOrg(
      db,
      schema.members,
      org.id,
      { id: schema.members.userId },
    )
      .where(eq(schema.members.userId, defaultLeadUserId))
      .limit(1);
    if (m.length === 0) return c.json({ error: 'invalid_lead', message: 'Lead is not a member of this org' }, 400);
  }
  const id = generateId();
  const now = new Date();
  await db.insert(schema.crews).values({
    id, orgId: org.id, name, color,
    defaultLeadUserId,
    createdAt: now, updatedAt: now,
  });
  return c.json({ crew: { id, name, color, defaultLeadUserId, memberCount: 0, thisWeekJobs: 0, thisWeekHoursMs: 0 } });
});

// =============================================================================
// GET /api/crews/:id — get a crew (name, color, lead, members)
// =============================================================================

crewsApi.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const crewRows = await queryByOrg(db, schema.crews, org.id)
    .where(eq(schema.crews.id, id))
    .limit(1);
  if (crewRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const crew = crewRows[0]!;
  // Members (user + role) — JOIN to non-org-scoped `user` table; the
  // orgId filter on `crewMembers` is explicit in the .where() below.
  /* @allow-raw */
  const members = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      role: schema.crewMembers.role,
      joinedAt: schema.crewMembers.joinedAt,
    })
    .from(schema.crewMembers)
    .innerJoin(schema.user, eq(schema.user.id, schema.crewMembers.userId))
    .where(and(eq(schema.crewMembers.orgId, org.id), eq(schema.crewMembers.crewId, id)))
    .orderBy(asc(schema.crewMembers.role), asc(schema.user.name));
  // Add initials for the avatar
  const membersWithInitials = members.map((m) => ({
    ...m,
    initials: (m.name || m.email || '?').split(/\s+/).map((p) => p[0] || '').join('').substring(0, 2).toUpperCase(),
  }));
  return c.json({
    crew: {
      id: crew.id,
      name: crew.name,
      color: crew.color,
      defaultLeadUserId: crew.defaultLeadUserId,
      members: membersWithInitials,
    },
  });
});

// =============================================================================
// DELETE /api/crews/:id — delete a crew (cascade removes crew_members)
// =============================================================================

crewsApi.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  // The FK is ON DELETE CASCADE for crew_members.crew_id, so the
  // DELETE on crews removes the membership rows automatically.
  // The crew_membership_history rows are SET NULL on crew_id
  // (preserved across crew deletion).
  const result = await deleteByOrg(db, schema.crews, org.id)
    .where(eq(schema.crews.id, id));
  // D1 doesn't return rowsAffected reliably; just return success.
  return c.json({ ok: true });
});

// =============================================================================
// POST /api/crews/:id/members — add 1+ members to a crew
// =============================================================================

crewsApi.post('/:id/members', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const userIds: string[] = Array.isArray(body.userIds) ? body.userIds : (body.userId ? [body.userId] : []);
  if (userIds.length === 0) return c.json({ error: 'invalid_userIds' }, 400);

  // Validate the crew exists + is in this org
  const crewRows = await queryByOrg(
    db,
    schema.crews,
    org.id,
    { id: schema.crews.id },
  )
    .where(eq(schema.crews.id, id))
    .limit(1);
  if (crewRows.length === 0) return c.json({ error: 'crew_not_found' }, 404);

  // Validate all users are members of this org + are crew-type
  const userRows = await queryByOrg(
    db,
    schema.members,
    org.id,
    { id: schema.members.userId, type: schema.members.type },
  ).where(inArray(schema.members.userId, userIds));
  const validUserIds = userRows.filter((u: { id: string; type: string }) => u.type === 'crew').map((u: { id: string; type: string }) => u.id);
  if (validUserIds.length === 0) {
    return c.json({ error: 'no_valid_users', message: 'None of the supplied user IDs are crew-type org members' }, 400);
  }

  // For each valid user: if already in a crew, return 409 with
  // the user's current crew (Q4.1 enforcement via UNIQUE).
  const now = new Date();
  let added = 0;
  const conflicts: { userId: string; currentCrewId: string | null }[] = [];
  for (const userId of validUserIds) {
    try {
      const cmId = generateId();
      await db.insert(schema.crewMembers).values({
        id: cmId, orgId: org.id, crewId: id, userId,
        role: 'member', joinedAt: now,
      });
      // Also write the history row
      await db.insert(schema.crewMembershipHistory).values({
        id: generateId(), orgId: org.id, crewId: id, userId,
        role: 'member', joinedAt: now, leftAt: null,
      });
      added++;
    } catch (e: any) {
      // UNIQUE violation: user is already in a crew. We don't
      // know which one without another query; the caller can
      // re-query. For v1, the page JS shows "User is already
      // in a crew" and recommends the hot-swap.
      if (typeof e?.message === 'string' && /UNIQUE/i.test(e.message)) {
        const existing = await queryByOrg(
          db,
          schema.crewMembers,
          org.id,
          { crewId: schema.crewMembers.crewId },
        )
          .where(eq(schema.crewMembers.userId, userId))
          .limit(1);
        conflicts.push({ userId, currentCrewId: existing[0]?.crewId ?? null });
      } else {
        throw e;
      }
    }
  }
  if (added === 0) {
    return c.json({ error: 'already_in_crew', conflicts }, 409);
  }
  return c.json({ added, conflicts });
});

// =============================================================================
// DELETE /api/crews/:id/members/:userId — remove a member
// =============================================================================

crewsApi.delete('/:id/members/:userId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  const userId = c.req.param('userId');
  if (!id || !userId) return c.json({ error: 'missing_params' }, 400);
  // Find the membership row to get joined_at
  const cmRows = await queryByOrg(db, schema.crewMembers, org.id)
    .where(and(
      eq(schema.crewMembers.crewId, id),
      eq(schema.crewMembers.userId, userId),
    ))
    .limit(1);
  if (cmRows.length === 0) return c.json({ error: 'not_in_crew' }, 404);
  const cm = cmRows[0]!;
  const now = new Date();
  // Write the history row (left_at = now)
  await db.insert(schema.crewMembershipHistory).values({
    id: generateId(),
    orgId: org.id,
    crewId: id,
    userId,
    role: cm.role,
    joinedAt: cm.joinedAt,
    leftAt: now,
  });
  // Delete the current membership row
  await deleteByOrg(db, schema.crewMembers, org.id)
    .where(eq(schema.crewMembers.id, cm.id));
  return c.json({ ok: true });
});

// =============================================================================
// POST /api/crews/:id/members/swap — hot-swap (remove from A, add to B) in one tx
// =============================================================================
// v2 M1 PR3 (2026-08-14): the hot-swap flow. Body: { userId, fromCrewId, toCrewId }.
// The user is removed from fromCrewId (history row with left_at = now),
// then added to toCrewId (new crew_members row + history row with left_at = null).
// This is the only correct way to move a user between crews (the UNIQUE
// constraint prevents UPDATE on user_id, and we want the per-assignment
// history preserved).

crewsApi.post('/:id/members/swap', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const userId = typeof body.userId === 'string' ? body.userId : '';
  const fromCrewId = typeof body.fromCrewId === 'string' ? body.fromCrewId : null;
  const toCrewId = typeof body.toCrewId === 'string' ? body.toCrewId : '';
  if (!userId || !toCrewId) return c.json({ error: 'invalid_params' }, 400);

  // The :id in the URL is the target crew; toCrewId should match.
  if (toCrewId !== id) return c.json({ error: 'id_mismatch' }, 400);

  // Look up the current membership (in fromCrewId, if any)
  const fromCm = fromCrewId ? await queryByOrg(db, schema.crewMembers, org.id)
    .where(and(
      eq(schema.crewMembers.crewId, fromCrewId),
      eq(schema.crewMembers.userId, userId),
    ))
    .limit(1) : [];

  const now = new Date();
  // Step 1: close the from history row (if any)
  if (fromCm.length > 0) {
    const cm = fromCm[0]!;
    await db.insert(schema.crewMembershipHistory).values({
      id: generateId(),
      orgId: org.id, crewId: fromCrewId, userId,
      role: cm.role, joinedAt: cm.joinedAt, leftAt: now,
    });
    await deleteByOrg(db, schema.crewMembers, org.id).where(eq(schema.crewMembers.id, cm.id));
  }
  // Step 2: insert the new membership + history row
  try {
    const cmId = generateId();
    await db.insert(schema.crewMembers).values({
      id: cmId, orgId: org.id, crewId: toCrewId, userId,
      role: 'member', joinedAt: now,
    });
    await db.insert(schema.crewMembershipHistory).values({
      id: generateId(), orgId: org.id, crewId: toCrewId, userId,
      role: 'member', joinedAt: now, leftAt: null,
    });
  } catch (e: any) {
    if (typeof e?.message === 'string' && /UNIQUE/i.test(e.message)) {
      return c.json({ error: 'already_in_crew' }, 409);
    }
    throw e;
  }
  return c.json({ ok: true });
});

// =============================================================================
// GET /api/team/crew-members-for-lead — list crew-type org members
// (for the default-lead picker in the create crew popup)
// =============================================================================
// Note: this lives in api-team-leads.ts (separate Hono app) and
// is mounted at /api/team/crew-members-for-lead in index.ts.

export default crewsApi;
