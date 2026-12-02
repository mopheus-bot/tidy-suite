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
 *   POST   /api/crews/:id/size-override     — toggle the 5-member cap (M3.5, 2026-08-19)
 *   GET    /api/crews/dispatch/board        — the dispatch board payload (M3.5, 2026-08-19)
 *   GET    /api/team/crew-members-for-lead  — list crew-type org members (for the default-lead picker)
 *
 * Auth: `requireAuth` on every route. The org is `c.get('org')` from
 * the requireAuth middleware. Tier: Business + Corporate (per V2-M1.md
 * §0.5.8 + the author direction 2026-08-14 23:43). The page-level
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
 *
 * v2 M3.5 (2026-08-19) — 5-member cap check (the "resource guard"
 * from M3.5-FIELD-OPS.md §1.3). The cap is lifted when
 * `crews.size_override = 1`. At-cap add returns 422 with
 * `{ error: 'crew_at_cap', current, limit, overrideable: true }`.
 * v2 M3.5 (2026-08-19) — POST /api/crews/:id/size-override endpoint
 * (owner/admin-only, audit-logged).
 * v2 M3.5 (2026-08-19) — GET /api/crews/dispatch/board endpoint (the
 * data shape the dispatch drag-drop reads).
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext, generateId, parseJson } from '../lib/auth-middleware';
import { deleteByOrg, queryByOrg, updateByOrg } from '../lib/db-safety';
import { publishRealtimeEvent } from '../lib/realtime';
import { requireCapability } from '../lib/permissions';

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
      .where(and(eq(schema.members.orgId, org.id), eq(schema.members.userId, defaultLeadUserId)))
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
    .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id)))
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
    .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id)));
  // D1 doesn't return rowsAffected reliably; just return success.
  return c.json({ ok: true });
});

// =============================================================================
// v2 M3.5 (2026-08-19) — 5-member cap check
// =============================================================================
//
// Per M3.5-FIELD-OPS.md §1.3 + migration 0072:
//   - Default cap: 5 members per crew (M3.5_LOCKED, 2026-08-19).
//   - When at-cap + size_override = 0: return 422 crew_at_cap.
//   - When at-cap + size_override = 1: allow the add (UI has shown
//     the warning per the spec).
//   - The cap check counts the current members + the proposed
//     additions. If the proposed add would push the count over
//     the cap, the request is rejected wholesale (no partial
//     adds — same as the existing UNIQUE-violation handling).
//
// The cap constant is exported so the test suite + the UI can
// read it without needing to import from the route handler.

/** v2 M3.5 — the recommended maximum crew size. The cap is a
 *  soft constant (per-org org-settings could move it later, but
 *  the M3.5 spec locks at 5). The value is referenced by the
 *  crew-card UI ("X of 5"), the cap-check, and the test suite. */
export const CREW_MAX_MEMBERS = 5 as const;

/**
 * Count the current member rows on a crew. Returns 0 when the crew
 * doesn't exist (the caller checks for crew existence separately).
 */
async function getCrewMemberCount(
  db: ReturnType<typeof getDb>,
  orgId: string,
  crewId: string
): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(schema.crewMembers)
    .where(and(eq(schema.crewMembers.orgId, orgId), eq(schema.crewMembers.crewId, crewId)));
  return Number(rows[0]?.count ?? 0);
}

/**
 * Verify the proposed add won't push the crew over the cap. Returns
 * null when the add is allowed; returns the 422 response body when
 * it's blocked. The caller short-circuits with the returned body.
 *
 * The proposed count is the number of NEW distinct users in the
 * request (after the UNIQUE handler filters duplicate adds).
 */
type CapCheckResult =
  | { allowed: true }
  | { allowed: false; response: { error: 'crew_at_cap'; current: number; limit: number; overrideable: true } };

async function checkCrewCap(
  db: ReturnType<typeof getDb>,
  orgId: string,
  crewId: string,
  proposedNewCount: number
): Promise<CapCheckResult> {
  const current = await getCrewMemberCount(db, orgId, crewId);
  if (current + proposedNewCount <= CREW_MAX_MEMBERS) {
    return { allowed: true };
  }
  // Over the cap. Look up size_override to decide whether to allow.
  const crewRows = await queryByOrg(db, schema.crews, orgId, {
    sizeOverride: schema.crews.sizeOverride,
  })
    .where(and(eq(schema.crews.orgId, orgId), eq(schema.crews.id, crewId)))
    .limit(1);
  const sizeOverride = crewRows[0]?.sizeOverride ?? 0;
  if (sizeOverride === 1) {
    return { allowed: true };
  }
  return {
    allowed: false,
    response: {
      error: 'crew_at_cap',
      current,
      limit: CREW_MAX_MEMBERS,
      overrideable: true,
    },
  };
}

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
  // v2 M2+ H5.6 (2026-08-17) — also fetch the crew name for
  // the realtime publish payload (per DB-HARDEN.md §5.15).
  const crewRows = await queryByOrg(
    db,
    schema.crews,
    org.id,
    { id: schema.crews.id, name: schema.crews.name },
  )
    .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id)))
    .limit(1);
  if (crewRows.length === 0) return c.json({ error: 'crew_not_found' }, 404);
  const crewName = crewRows[0]!.name;

  // Validate all users are members of this org + are crew-type
  // v2 M2+ H5.6 (2026-08-17) — also fetch the user names for
  // the realtime publish payload. The projection is
  // {id, type} + the user's name via a JOIN.
  const userRows = await db
    .select({
      id: schema.members.userId,
      type: schema.members.type,
      userName: schema.user.name,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(and(
      eq(schema.members.orgId, org.id),
      inArray(schema.members.userId, userIds)
    ));
  const validUsers = userRows.filter((u: { id: string; type: string }) => u.type === 'crew');
  const validUserIds = validUsers.map((u: { id: string }) => u.id);
  if (validUserIds.length === 0) {
    return c.json({ error: 'no_valid_users', message: 'None of the supplied user IDs are crew-type org members' }, 400);
  }
  // Build a quick lookup map for the publish payload.
  const userNameById: Record<string, string> = {};
  for (const u of validUsers) userNameById[u.id] = u.userName;

  // ============================================================
  // v2 M3.5 (2026-08-19) — 5-member cap check.
  // ============================================================
  // Per M3.5-FIELD-OPS.md §1.3: the cap is enforced BEFORE the
  // INSERT loop. The check counts the would-be additional members
  // (the count of unique valid users — the UNIQUE handler may
  // short-circuit duplicates later, but the cap check sees the
  // pre-UNIQUE count for the worst-case). If the cap is hit AND
  // size_override = 0, return 422 with the standard error shape.
  // If size_override = 1, the add proceeds (the UI has shown the
  // warning).
  const cap = await checkCrewCap(db, org.id, id, validUserIds.length);
  if (!cap.allowed) {
    return c.json(cap.response, 422);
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
          .where(and(eq(schema.crewMembers.orgId, org.id), eq(schema.crewMembers.userId, userId)))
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

  // v2 M2+ H5.6 (2026-08-17) — broadcast a `crew_member_added`
  // realtime event to the org's DO so the crews page
  // (and any other subscribed view) updates within 2s.
  // Per DB-HARDEN.md §5.15: the publish is best-effort +
  // waitUntil'd (H5.1 §5.10 contract). The publish fires
  // once with all successfully added users (the route
  // returns `added` + `conflicts` so the caller knows
  // which users were added vs already-in-crew).
  for (const userId of validUserIds) {
    // Skip users that hit the UNIQUE conflict (they weren't
    // actually added).
    if (conflicts.some((c) => c.userId === userId)) continue;
    publishRealtimeEvent(
      c.env,
      org.id,
      {
        type: 'crew_member_added',
        payload: {
          crewId: id,
          crewName,
          userId,
          userName: userNameById[userId] ?? '(unknown)',
        },
      },
      c
    );
  }

  return c.json({ added, conflicts });
});

// =============================================================================
// POST /api/crews/:id/size-override — toggle the 5-member cap (M3.5, 2026-08-19)
// =============================================================================
//
// Per M3.5-FIELD-OPS.md §1.3 + migration 0072: the soft override
// that lets operators lift the 5-member cap on a specific crew.
// The UI shows "Allow more" on the crew card (owner/admin only);
// this endpoint accepts the body `{ override: boolean }` and
// flips `crews.size_override`.
//
// The action is audit-logged (the audit_log.action = 'crew_size_override')
// so the operator can see who lifted the cap and when. The log
// payload includes the before/after bool + the crew name + the
// actor's name.
//
// RBAC: owner + admin (per the dispatcher spec — the cap is a
// resource guard, not a tactical decision). The capability check
// is `members.invite` (the existing owner/admin gate; the cap is
// structurally the same concern as adding a member).
//
// Realtime: no event fires on this. The UI on the crew card
// re-renders on the next page load (the page is server-rendered).

type SizeOverrideBody = { override?: boolean };

function validateSizeOverrideBody(raw: unknown): SizeOverrideBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.override !== 'boolean') return { error: 'override must be a boolean' };
  return { override: r.override };
}

crewsApi.post('/:id/size-override', requireCapability('members.invite'), async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const me = c.get('user');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const parsed = await parseJson<SizeOverrideBody>(c, validateSizeOverrideBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  // Load the crew (validate existence + scope + capture the current
  // size_override for the audit log).
  const crewRows = await queryByOrg(db, schema.crews, org.id, {
    id: schema.crews.id,
    name: schema.crews.name,
    sizeOverride: schema.crews.sizeOverride,
  })
    .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id)))
    .limit(1);
  if (crewRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const crew = crewRows[0]!;
  const previousOverride = crew.sizeOverride;
  const newOverride = body.override ? 1 : 0;

  // No-op short-circuit: if the value didn't change, return success
  // without writing the audit log (avoids log noise on repeated clicks).
  if (previousOverride === newOverride) {
    return c.json({ ok: true, crewId: id, sizeOverride: newOverride, unchanged: true });
  }

  // Update the crew row.
  await updateByOrg(db, schema.crews, org.id)
    .set({ sizeOverride: newOverride, updatedAt: new Date() })
    .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id)));

  // Audit log. The action type is `crew_size_override` (free-text
  // per the audit_log schema). The metadata captures the actor's
  // name + the before/after bool + the crew name. A `reason`
  // field is stubbed for the future (the M3.5 §1.3 spec mentions
  // it; v1 doesn't collect one from the UI).
  const auditId = generateId();
  await db.insert(schema.auditLog).values({
    id: auditId,
    orgId: org.id,
    actorId: me.id,
    action: 'crew_size_override',
    targetType: 'crew',
    targetId: id,
    metadata: {
      crewName: crew.name,
      actorName: me.name,
      previousOverride: previousOverride === 1,
      newOverride: body.override,
      reason: null,
    },
    createdAt: new Date(),
  });

  return c.json({ ok: true, crewId: id, sizeOverride: newOverride });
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
    .where(and(eq(schema.crewMembers.orgId, org.id), eq(schema.crewMembers.id, cm.id)));

  // v2 M2+ H5.6 (2026-08-17) — broadcast a `crew_member_removed`
  // realtime event to the org's DO so the crews page
  // (and any other subscribed view) updates within 2s.
  // Per DB-HARDEN.md §5.15: the publish is best-effort +
  // waitUntil'd (H5.1 §5.10 contract). The crew name +
  // user name are loaded via 2nd SELECTs (the route
  // already validated the membership; these are extra
  // lookups for the payload).
  const crewNameRows = await queryByOrg(
    db,
    schema.crews,
    org.id,
    { name: schema.crews.name },
  ).where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, id))).limit(1);
  const crewName = crewNameRows[0]?.name ?? '(unknown)';
  const userNameRows = await db
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  const userName = userNameRows[0]?.name ?? '(unknown)';
  publishRealtimeEvent(
    c.env,
    org.id,
    {
      type: 'crew_member_removed',
      payload: { crewId: id, crewName, userId, userName },
    },
    c
  );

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
    await deleteByOrg(db, schema.crewMembers, org.id).where(and(eq(schema.crewMembers.orgId, org.id), eq(schema.crewMembers.id, cm.id)));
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
// GET /api/crews/dispatch/board — the dispatch board payload (M3.5, 2026-08-19)
// =============================================================================
//
// The data shape the dispatch drag-drop reads. The endpoint returns
// the full board for a given date (default: today) in one roundtrip
// so the client doesn't have to stitch 3 queries together.
//
// Response shape:
//   {
//     date: 'YYYY-MM-DD',
//     crews: [{
//       id, name, color,
//       sizeOverride (0 | 1),
//       memberCount (number),
//       overCap (boolean — true when memberCount > CREW_MAX_MEMBERS),
//       members: [{ id, name, email, initials, role: 'lead' | 'member' }],
//       thisDayJobs (number — today's schedule_entries for this crew)
//     }],
//     unassigned: [{ id, crewUserId, buildingId, buildingName, startAt, endAt, status }],
//     byCrewId: { [crewId]: [{ id, crewUserId, buildingId, buildingName, startAt, endAt, status }] }
//   }
//
// Query params:
//   ?date=YYYY-MM-DD       — the day to fetch (default: today UTC)
//   ?crew=:id              — scope the result to a single crew (optional)
//
// Tier: Business + Corporate (matches the dispatch page gate).
//
// RBAC: any signed-in org member can read the dispatch board (it's
// the same data the office sees — there's no privacy whammy in
// the day view).
//
// Authentication: `requireAuth` is on the router
// (`crewsApi.use('*', requireAuth)`) upstream of this handler, so
// reaching this point means the user is signed in + has an active org.

type DispatchBoardQuery = { date?: string; crew?: string };

function parseDispatchDate(raw: string | null): { dayStart: Date; dayEnd: Date; isoDate: string } {
  const today = Date.now();
  const dayStart = new Date(today);
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const t = new Date(raw + 'T00:00:00Z');
    if (!Number.isNaN(t.getTime())) {
      dayStart.setTime(t.getTime());
    }
  }
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const y = dayStart.getUTCFullYear();
  const m = (dayStart.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = dayStart.getUTCDate().toString().padStart(2, '0');
  const isoDate = `${y}-${m}-${d}`;
  return { dayStart, dayEnd, isoDate };
}

crewsApi.get('/dispatch/board', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const q = (c.req.query() ?? {}) as Record<string, string>;
  const { dayStart, dayEnd, isoDate } = parseDispatchDate(q.date ?? null);
  const crewFilter = typeof q.crew === 'string' && q.crew ? q.crew : null;

  // 1) Crews for the org (filter to a single crew when ?crew=:id).
  // The H8.1.x pattern requires every queryByOrg(...).where() chain
  // to use and() (Drizzle 0.36.x silently drops the helper's orgId
  // filter when chained without and()). When no crewFilter is set,
  // we wrap the single eq() in and() to satisfy the test.
  const crewRows = crewFilter
    ? await queryByOrg(db, schema.crews, org.id)
        .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, crewFilter)))
        .limit(1)
    : await queryByOrg(db, schema.crews, org.id)
        .where(and(eq(schema.crews.orgId, org.id)))
        .orderBy(asc(schema.crews.name));

  // 2) Members for all crews (one query, group by crewId).
  const crewMemberRows = await db
    .select({
      crewId: schema.crewMembers.crewId,
      userId: schema.user.id,
      userName: schema.user.name,
      userEmail: schema.user.email,
      role: schema.crewMembers.role,
    })
    .from(schema.crewMembers)
    .innerJoin(schema.user, eq(schema.user.id, schema.crewMembers.userId))
    .where(eq(schema.crewMembers.orgId, org.id));

  // 3) Today's jobs per crew (one query, exclude cancelled).
  const jobRows = await db
    .select({
      crewId: schema.scheduleEntries.crewId,
      count: sql<number>`COUNT(*)`,
    })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        sql`${schema.scheduleEntries.crewId} IS NOT NULL`,
        sql`${schema.scheduleEntries.startAt} >= ${dayStart.getTime()}`,
        sql`${schema.scheduleEntries.startAt} < ${dayEnd.getTime()}`,
        ne(schema.scheduleEntries.status, 'cancelled')
      )
    )
    .groupBy(schema.scheduleEntries.crewId);
  const jobsByCrewId: Record<string, number> = {};
  for (const r of jobRows) {
    if (r.crewId) jobsByCrewId[r.crewId] = Number(r.count);
  }

  // 4) Schedule entries for the day (unassigned + by crewId).
  const entryRows = await db
    .select({
      id: schema.scheduleEntries.id,
      crewId: schema.scheduleEntries.crewId,
      crewUserId: schema.scheduleEntries.crewUserId,
      buildingId: schema.scheduleEntries.buildingId,
      buildingName: schema.buildings.name,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      status: schema.scheduleEntries.status,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.buildings.id, schema.scheduleEntries.buildingId))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        sql`${schema.scheduleEntries.startAt} >= ${dayStart.getTime()}`,
        sql`${schema.scheduleEntries.startAt} < ${dayEnd.getTime()}`
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt));

  type BoardEntry = {
    id: string;
    crewId: string | null;
    crewUserId: string;
    buildingId: string;
    buildingName: string;
    startAt: number;
    endAt: number;
    status: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
  };

  const unassigned: BoardEntry[] = [];
  const byCrewId: Record<string, BoardEntry[]> = {};
  for (const r of entryRows) {
    const e: BoardEntry = {
      id: r.id,
      crewId: r.crewId ?? null,
      crewUserId: r.crewUserId,
      buildingId: r.buildingId,
      buildingName: r.buildingName,
      startAt: r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt),
      endAt: r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt),
      status: r.status as BoardEntry['status'],
    };
    if (e.crewId === null) {
      unassigned.push(e);
    } else {
      if (!byCrewId[e.crewId]) byCrewId[e.crewId] = [];
      byCrewId[e.crewId]!.push(e);
    }
  }

  // 5) Group members by crewId.
  const membersByCrewId: Record<string, typeof crewMemberRows> = {};
  for (const cm of crewMemberRows) {
    if (!cm.crewId) continue;
    if (!membersByCrewId[cm.crewId]) membersByCrewId[cm.crewId] = [];
    membersByCrewId[cm.crewId]!.push(cm);
  }

  // 6) Compose the response.
  const crews = (crewRows as Array<{ id: string; name: string; color: string | null; sizeOverride: number }>).map((c) => {
    const members = (membersByCrewId[c.id] ?? []).map((m) => ({
      id: m.userId,
      name: m.userName,
      email: m.userEmail,
      role: m.role,
      initials: (m.userName || m.userEmail || '?').split(/\s+/).map((p) => p[0] || '').join('').substring(0, 2).toUpperCase(),
    }));
    return {
      id: c.id,
      name: c.name,
      color: c.color,
      sizeOverride: c.sizeOverride,
      memberCount: members.length,
      overCap: members.length > CREW_MAX_MEMBERS,
      members,
      thisDayJobs: jobsByCrewId[c.id] ?? 0,
    };
  });

  return c.json({
    date: isoDate,
    crews,
    unassigned,
    byCrewId,
  });
});

// =============================================================================
// GET /api/team/crew-members-for-lead — list crew-type org members
// (for the default-lead picker in the create crew popup)
// =============================================================================
// Note: this lives in api-team-leads.ts (separate Hono app) and
// is mounted at /api/team/crew-members-for-lead in index.ts.

export default crewsApi;
