/**
 * crew-history.ts — Range-join helpers for the crew membership
 * history table (v2 M1 PR3, 2026-08-14).
 *
 * The `crew_membership_history` table (migration 0038b) is the
 * single source of truth for "who was on which crew at time T".
 * The "current state" `crew_members` table is just a denormalized
 * cache of the active row in history. The helper functions in
 * this file are the only correct way to answer historical
 * questions about crew membership.
 *
 * Why: a user might be on Crew A for a job, then move to Crew B.
 * The schedule entry for that job stores `crew_id = A`, and the
 * "who was on that crew at the time" question is answered by
 * range-joining the history rows that overlap the job's
 * `start_at`. The historical record is immutable — no UPDATEs,
 * only INSERTs.
 *
 * Use cases:
 *   1. The Dispatch view (Q4.2, PR3.2.c follow-up): render the
 *      per-assignment crew-membership snapshot for a
 *      `schedule_entry` (the name list in the order they were
 *      when the job was assigned).
 *   2. The Crews page's "this-week hours" stat (PR3.2): sum
 *      time_entries within the current week, for users who were
 *      on the crew at any point in the window. (The V1 helper
 *      uses the live `crew_members` table; the V2 helper uses
 *      history so that the stat is correct even when a user
 *      moved crews mid-week.)
 *   3. Audit / reporting: "where was Alice on date X?" — joins
 *      `crew_membership_history` to a user_id + org_id.
 */
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

type Db = ReturnType<typeof getDb>;

export type CrewMembershipAtTime = {
  userId: string;
  userName: string | null;
  userEmail: string | null;
  role: 'lead' | 'member';
  joinedAt: number; // ms epoch
  leftAt: number | null; // null = still active
};

/**
 * Return the list of users who were on `crewId` at the moment
 * `atMs` (ms epoch). Sorted by joinedAt ASC (oldest members
 * first — preserves the historical order on the dispatch view).
 *
 * "On the crew at time T" means:
 *   - joinedAt <= T
 *   - AND (leftAt IS NULL OR leftAt > T)
 *
 * The query LEFT JOINs to the `user` table for the name + email
 * (so the dispatch view doesn't need a second roundtrip).
 *
 * Example:
 *   getMembersAtTime(db, 'org_123', 'crew_abc', Date.now() - 86400000)
 *   // → users who were on crew_abc 24h ago
 */
export async function getMembersAtTime(
  db: Db,
  orgId: string,
  crewId: string,
  atMs: number
): Promise<CrewMembershipAtTime[]> {
  const rows = await db
    .select({
      userId: schema.crewMembershipHistory.userId,
      userName: schema.user.name,
      userEmail: schema.user.email,
      role: schema.crewMembershipHistory.role,
      joinedAt: schema.crewMembershipHistory.joinedAt,
      leftAt: schema.crewMembershipHistory.leftAt,
    })
    .from(schema.crewMembershipHistory)
    .leftJoin(schema.user, eq(schema.user.id, schema.crewMembershipHistory.userId))
    .where(
      and(
        eq(schema.crewMembershipHistory.orgId, orgId),
        eq(schema.crewMembershipHistory.crewId, crewId),
        lte(schema.crewMembershipHistory.joinedAt, new Date(atMs)),
        or(
          isNull(schema.crewMembershipHistory.leftAt),
          sql`${schema.crewMembershipHistory.leftAt} > ${atMs}`
        )
      )
    )
    .orderBy(asc(schema.crewMembershipHistory.joinedAt));
  return rows.map((r) => ({
    userId: r.userId,
    userName: r.userName,
    userEmail: r.userEmail,
    role: r.role as 'lead' | 'member',
    joinedAt: r.joinedAt instanceof Date ? r.joinedAt.getTime() : Number(r.joinedAt),
    leftAt: r.leftAt instanceof Date ? r.leftAt.getTime() : (r.leftAt ? Number(r.leftAt) : null),
  }));
}

/**
 * Return the list of users who are CURRENTLY on `crewId` (the
 * active membership). Convenience wrapper that calls
 * `getMembersAtTime` with `atMs = Date.now()`.
 *
 * For most read paths (the Crews page directory, the
 * schedule's current-week view), this is what you want.
 */
export async function getCurrentMembers(
  db: Db,
  orgId: string,
  crewId: string
): Promise<CrewMembershipAtTime[]> {
  return getMembersAtTime(db, orgId, crewId, Date.now());
}

/**
 * Return the user's crew membership history (one row per
 * join/leave event), sorted by joinedAt ASC. Used for audit +
 * the "where was Alice on date X?" reports.
 */
export async function getUserHistory(
  db: Db,
  orgId: string,
  userId: string
): Promise<CrewMembershipAtTime[]> {
  const rows = await db
    .select({
      userId: schema.crewMembershipHistory.userId,
      userName: schema.user.name,
      userEmail: schema.user.email,
      role: schema.crewMembershipHistory.role,
      joinedAt: schema.crewMembershipHistory.joinedAt,
      leftAt: schema.crewMembershipHistory.leftAt,
    })
    .from(schema.crewMembershipHistory)
    .leftJoin(schema.user, eq(schema.user.id, schema.crewMembershipHistory.userId))
    .where(and(
      eq(schema.crewMembershipHistory.orgId, orgId),
      eq(schema.crewMembershipHistory.userId, userId),
    ))
    .orderBy(asc(schema.crewMembershipHistory.joinedAt));
  return rows.map((r) => ({
    userId: r.userId,
    userName: r.userName,
    userEmail: r.userEmail,
    role: r.role as 'lead' | 'member',
    joinedAt: r.joinedAt instanceof Date ? r.joinedAt.getTime() : Number(r.joinedAt),
    leftAt: r.leftAt instanceof Date ? r.leftAt.getTime() : (r.leftAt ? Number(r.leftAt) : null),
  }));
}
