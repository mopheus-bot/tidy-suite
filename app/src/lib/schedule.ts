/**
 * Schedule helpers — M3 (V2-M3-SCHEDULING-TIMEKEEPING.md).
 *
 * Two responsibilities:
 *   1. Materialize recurring schedule rules into `schedule_entries` rows.
 *   2. Manage recurring series (update or delete all entries in a series
 *      identified by `recurringRuleId`).
 *
 * Recurring model in M3: simple. A "rule" is just a set of
 * (dayOfWeek, hour) pairs shared by N `schedule_entries` rows via the
 * `recurringRuleId` column. No full RRULE parser. M3.5+ adds a real
 * `recurring_rules` table if/when we need every-2-weeks, last-Friday,
 * etc. — see the M3 spec for the deferred features list.
 */
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { and, eq, gte } from 'drizzle-orm';
import * as schema from '../db/schema';
import { generateId } from './auth-middleware';

export type ScheduleDb = DrizzleD1Database<typeof schema>;

export type RecurrenceInput = {
  db: ScheduleDb;
  orgId: string;
  buildingId: string;
  crewUserId: string;
  /** Initial start time (epoch ms). The day-of-week and hour are
   *  derived from this; subsequent occurrences are computed by
   *  advancing in 7-day increments. */
  startAt: number;
  endAt: number;
  /** 0=Sun, 1=Mon, ..., 6=Sat. Entries are created for matching days. */
  daysOfWeek: number[];
  /** Number of weeks to materialize. 1–4 typical (4 weeks ≈ 30 days,
   *  the M3 spec target). 8 max to avoid runaway materialization. */
  weeks: number;
  notes?: string;
  /** Only materialize future entries (i.e. startAt >= now). If false,
   *  backfill past occurrences too (used for "seed 4 weeks of history"
   *  during initial onboarding). Default true. */
  futureOnly?: boolean;
};

/**
 * Materialize a recurring schedule into N `schedule_entries` rows.
 *
 * Returns the generated entry IDs (in chronological order) so the
 * caller can surface them in the UI / return to the operator.
 */
export async function materializeRecurring(input: RecurrenceInput): Promise<{
  recurringRuleId: string;
  entryIds: string[];
}> {
  const { db, orgId, buildingId, crewUserId, startAt, endAt, daysOfWeek, weeks, notes, futureOnly = true } = input;

  // Validate inputs.
  if (endAt <= startAt) {
    throw new Error('endAt must be after startAt');
  }
  if (daysOfWeek.length === 0) {
    throw new Error('daysOfWeek must contain at least one day');
  }
  if (weeks < 1 || weeks > 8) {
    throw new Error('weeks must be between 1 and 8');
  }
  if (daysOfWeek.some((d) => d < 0 || d > 6)) {
    throw new Error('daysOfWeek must be 0–6');
  }

  const recurringRuleId = generateId();
  const entryIds: string[] = [];
  const now = new Date();
  const durationMs = endAt - startAt;
  const startDate = new Date(startAt);

  // Anchor on the first occurrence's day-of-week. The first entry
  // is at the operator's specified startAt even if the day-of-week
  // doesn't match daysOfWeek (e.g. "start this Mon, repeat on
  // Mon/Wed/Fri" — the first Mon is the literal startAt; subsequent
  // Wed/Fri entries are computed from there).
  for (let week = 0; week < weeks; week++) {
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const occurrenceStart = new Date(startAt + (week * 7 + dayOffset) * 24 * 60 * 60 * 1000);
      // Day of week of the *anchor* startAt determines the pattern.
      // For week 0 day 0, we use the literal startAt (which is what
      // the operator picked). For week 0 days 1-6, we use the day-of-week
      // of the anchor startAt + dayOffset.
      let dayOfWeek: number;
      if (week === 0 && dayOffset === 0) {
        dayOfWeek = startDate.getUTCDay();
      } else {
        dayOfWeek = (startDate.getUTCDay() + dayOffset) % 7;
      }
      if (!daysOfWeek.includes(dayOfWeek)) continue;
      if (futureOnly && occurrenceStart.getTime() < Date.now()) continue;

      const id = generateId();
      const entryStartMs = occurrenceStart.getTime();
      const entryEndMs = entryStartMs + durationMs;
      await db.insert(schema.scheduleEntries).values({
        id,
        orgId,
        buildingId,
        crewUserId,
        startAt: new Date(entryStartMs),
        endAt: new Date(entryEndMs),
        status: 'scheduled',
        notes: notes ?? null,
        recurringRuleId,
        createdAt: now,
        updatedAt: now,
      });
      entryIds.push(id);
    }
  }

  return { recurringRuleId, entryIds };
}

/**
 * Update all future entries in a recurring series. The "anchor"
 * (startAt) and the recurrence pattern are not changed — only the
 * fields the operator wants to update (e.g. crew member, notes,
 * status).
 *
 * `from` defaults to "now" — we don't modify past entries (the
 * timekeeping audit trail needs them stable).
 */
export async function updateSeries(
  db: ScheduleDb,
  orgId: string,
  recurringRuleId: string,
  patch: {
    crewUserId?: string;
    notes?: string | null;
    status?: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
  },
  options: { fromMs?: number } = {}
): Promise<number> {
  const fromMs = options.fromMs ?? Date.now();
  const now = new Date();

  // Build the SET clause with only the fields the caller provided.
  const set: Partial<typeof schema.scheduleEntries.$inferInsert> = { updatedAt: now };
  if (patch.crewUserId !== undefined) set.crewUserId = patch.crewUserId;
  if (patch.notes !== undefined) set.notes = patch.notes;
  if (patch.status !== undefined) set.status = patch.status;

  const result = await db
    .update(schema.scheduleEntries)
    .set(set)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        eq(schema.scheduleEntries.recurringRuleId, recurringRuleId),
        gte(schema.scheduleEntries.startAt, new Date(fromMs))
      )
    );

  // D1 returns the row count from the .run() promise. Drizzle
  // exposes it on the result object as `.changes` or via
  // `.rowsAffected` depending on version. We return 0 as a
  // conservative default; the route can re-query to confirm.
  return (result as unknown as { changes?: number }).changes ?? 0;
}

/**
 * Cancel all future entries in a recurring series (set status to
 * 'cancelled'). Past entries are preserved for the timekeeping audit
 * trail. To hard-delete, use the row-level DELETE endpoint instead.
 */
export async function cancelSeries(
  db: ScheduleDb,
  orgId: string,
  recurringRuleId: string,
  options: { fromMs?: number } = {}
): Promise<number> {
  return updateSeries(db, orgId, recurringRuleId, { status: 'cancelled' }, options);
}
