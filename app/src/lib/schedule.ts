/**
 * Schedule helpers — M3 (archive/V2-M3-SCHEDULING-TIMEKEEPING.md).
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
import { and, asc, eq, gte } from 'drizzle-orm';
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

  // D1's .run() returns { success, meta: { changes, ... } } (see
  // @cloudflare/workers-types D1Meta). Drizzle's D1 driver exposes
  // that shape directly on the chained .where() result. Earlier
  // versions of this helper read .changes at the top level, which
  // is always undefined — the cancellation toast would show
  // "Cancelled 0 entries" even though 18 rows had been written. The
  // detail page already reloads on success so the count is purely
  // informational, but the real number is cheap to surface.
  return (result as unknown as {
    meta?: { changes?: number };
  }).meta?.changes ?? 0;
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

// ============================================================================
// Series listing + extension (v2 M3.5 §12.3, Task #12 — shipped 2026-08-20)
//
// The M3 spec deferred a full `recurring_rules` table. M3.5 §12.3
// lifts the constraint that "the recurring_rules table is missing"
// into "we don't need one" — the v1 pattern (every N days at H:MM,
// shared via recurringRuleId) is fully encoded in the
// schedule_entries rows themselves. So all series metadata is
// derived from the entries via aggregate queries.
// ============================================================================

/** Pure: the next occurrence (epoch ms) AFTER `afterMs` for the
 *  given day-of-week pattern + UTC anchor time. Walks day-by-day
 *  for up to 7 days; returns null when no match (impossible for
 *  any non-empty daysOfWeek). */
function nextOccurrenceAfter(
  afterMs: number,
  daysOfWeek: number[],
  hour: number,
  minute: number,
  second: number
): number {
  for (let dayOffset = 1; dayOffset <= 7; dayOffset++) {
    const candidate = new Date(afterMs + dayOffset * 24 * 60 * 60 * 1000);
    if (!daysOfWeek.includes(candidate.getUTCDay())) continue;
    candidate.setUTCHours(hour, minute, second, 0);
    if (candidate.getTime() > afterMs) return candidate.getTime();
  }
  // Defensive: unreachable when daysOfWeek.length > 0.
  return afterMs + 7 * 24 * 60 * 60 * 1000;
}

/**
 * One row in the recurring-series list (returned by `listRecurringSeries`).
 * The series metadata is derived from `schedule_entries` (no
 * `recurring_rules` table — per M3.5 §12.3, the v1 recurrence
 * pattern is "every N days at H:MM" which is fully encoded in the
 * entries themselves).
 */
export interface RecurringSeriesRow {
  ruleId: string;
  buildingId: string;
  crewUserId: string;
  /** Total entries materialized so far (incl. cancelled / completed). */
  entryCount: number;
  /** Entries still active (scheduled or in_progress, not terminal). */
  activeEntryCount: number;
  /** Earliest entry startAt (the original anchor). */
  firstStartAt: number;
  /** Latest entry startAt (the materialization horizon). */
  lastStartAt: number;
  /** Next future entry startAt (null when the rule is exhausted). */
  nextStartAt: number | null;
  /** Days of week derived from the materialized entries. */
  daysOfWeek: number[];
}

/**
 * List all recurring series for an org. Groups by `recurringRuleId`
 * (excludes nulls — one-off entries don't have a rule). Returns
 * rows sorted by `lastStartAt DESC` (most recently materialized
 * first).
 */
export async function listRecurringSeries(
  db: ScheduleDb,
  orgId: string
): Promise<RecurringSeriesRow[]> {
  const rows = await db
    .select({
      ruleId: schema.scheduleEntries.recurringRuleId,
      buildingId: schema.scheduleEntries.buildingId,
      crewUserId: schema.scheduleEntries.crewUserId,
      startAt: schema.scheduleEntries.startAt,
      status: schema.scheduleEntries.status,
    })
    .from(schema.scheduleEntries)
    .where(eq(schema.scheduleEntries.orgId, orgId))
    .orderBy(asc(schema.scheduleEntries.startAt));

  // Group in JS (no SQL GROUP BY because we need a derived
  // `daysOfWeek` Set + the `nextStartAt` requires a status filter
  // that's simpler to compute per-row).
  const grouped = new Map<
    string,
    {
      buildingId: string;
      crewUserId: string;
      allStartAts: number[];
      activeStartAts: number[];
      futureStartAts: number[];
      daysOfWeek: Set<number>;
    }
  >();
  for (const r of rows) {
    if (!r.ruleId) continue;
    let entry = grouped.get(r.ruleId);
    if (!entry) {
      entry = {
        buildingId: r.buildingId,
        crewUserId: r.crewUserId,
        allStartAts: [],
        activeStartAts: [],
        futureStartAts: [],
        daysOfWeek: new Set<number>(),
      };
      grouped.set(r.ruleId, entry);
    }
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    entry.allStartAts.push(startMs);
    if (r.status === 'scheduled' || r.status === 'in_progress') {
      entry.activeStartAts.push(startMs);
      if (startMs >= Date.now()) entry.futureStartAts.push(startMs);
    }
    entry.daysOfWeek.add(new Date(startMs).getUTCDay());
  }

  const result: RecurringSeriesRow[] = [];
  for (const [ruleId, e] of grouped.entries()) {
    const sortedAll = [...e.allStartAts].sort((a, b) => a - b);
    const futureSorted = [...e.futureStartAts].sort((a, b) => a - b);
    result.push({
      ruleId,
      buildingId: e.buildingId,
      crewUserId: e.crewUserId,
      entryCount: e.allStartAts.length,
      activeEntryCount: e.activeStartAts.length,
      firstStartAt: sortedAll[0] ?? 0,
      lastStartAt: sortedAll[sortedAll.length - 1] ?? 0,
      nextStartAt: futureSorted[0] ?? null,
      daysOfWeek: [...e.daysOfWeek].sort((a, b) => a - b),
    });
  }
  result.sort((a, b) => b.lastStartAt - a.lastStartAt);
  return result;
}

/**
 * Extend the materialization horizon for a series by N more weeks.
 * Reads the latest entry's anchor (day + UTC time) + the series'
 * pattern (daysOfWeek), computes the next occurrence AFTER the
 * current horizon, then materializes N more weeks from there.
 *
 * Returns the new entry IDs. The operation is idempotent only in
 * the sense that calling it twice with the same `weeks` will add
 * 2x the entries — the cron uses `weeks=2` per tick (per the §12.3
 * spec's "next 30 days" target) so a single missed tick leaves a
 * small gap (acceptable).
 */
export async function extendSeries(
  db: ScheduleDb,
  orgId: string,
  recurringRuleId: string,
  weeks: number
): Promise<string[]> {
  if (weeks < 1 || weeks > 8) {
    throw new Error('weeks must be between 1 and 8');
  }

  // Find the latest entry for this rule (sorted ASC; the last is the horizon).
  const latestRows = await db
    .select({
      buildingId: schema.scheduleEntries.buildingId,
      crewUserId: schema.scheduleEntries.crewUserId,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      notes: schema.scheduleEntries.notes,
    })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        eq(schema.scheduleEntries.recurringRuleId, recurringRuleId)
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt));
  if (latestRows.length === 0) {
    throw new Error('No entries found for this recurring rule');
  }
  const anchor = latestRows[0]!;
  const latest = latestRows[latestRows.length - 1]!;
  const anchorStartMs = latest.startAt instanceof Date
    ? latest.startAt.getTime()
    : Number(latest.startAt);
  const anchorEndMs = latest.endAt instanceof Date
    ? latest.endAt.getTime()
    : Number(latest.endAt);
  const durationMs = anchorEndMs - anchorStartMs;

  // Recover the daysOfWeek pattern from the existing entries. We
  // sample the first 28 (4 weeks × 7 days is the max for a v1
  // pattern with one entry per day).
  const daysOfWeek = [...new Set(
    latestRows
      .slice(0, 28)
      .map((r) => {
        const ms = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
        return new Date(ms).getUTCDay();
      })
  )].sort((a, b) => a - b);
  if (daysOfWeek.length === 0) {
    throw new Error('Could not recover daysOfWeek from existing entries');
  }

  // The anchor UTC time is preserved (we don't drift across DST —
  // the schedule is UTC throughout).
  const anchorDate = new Date(anchorStartMs);
  const hour = anchorDate.getUTCHours();
  const minute = anchorDate.getUTCMinutes();
  const second = anchorDate.getUTCSeconds();

  // The next occurrence strictly AFTER the current horizon.
  const nextStart = nextOccurrenceAfter(
    anchorStartMs,
    daysOfWeek,
    hour,
    minute,
    second
  );

  // Materialize N more weeks starting from `nextStart`. We emit
  // rows directly (bypassing materializeRecurring which always
  // anchors on the operator's startAt) so we can stack N weeks
  // without re-walking the past.
  const entryIds: string[] = [];
  const now = new Date();
  for (let week = 0; week < weeks; week++) {
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const occurrenceStart = nextStart + (week * 7 + dayOffset) * 24 * 60 * 60 * 1000;
      const dow = new Date(occurrenceStart).getUTCDay();
      if (!daysOfWeek.includes(dow)) continue;
      const id = generateId();
      const startMs = occurrenceStart;
      const endMs = startMs + durationMs;
      await db.insert(schema.scheduleEntries).values({
        id,
        orgId,
        buildingId: anchor.buildingId,
        crewUserId: anchor.crewUserId,
        startAt: new Date(startMs),
        endAt: new Date(endMs),
        status: 'scheduled',
        notes: anchor.notes ?? null,
        recurringRuleId,
        createdAt: now,
        updatedAt: now,
      });
      entryIds.push(id);
    }
  }

  return entryIds;
}

/** Recurring series detail for /api/recurring-rules/:id (the page
 *  shows the metadata + the next 30 future entries). */
export interface RecurringSeriesDetail extends RecurringSeriesRow {
  /** Next 30 future entries (in chronological order). */
  upcomingEntries: Array<{
    id: string;
    startAt: number;
    endAt: number;
    status: string;
  }>;
  /** Most recent N entries that the operator may want to inspect. */
  recentEntries: Array<{
    id: string;
    startAt: number;
    endAt: number;
    status: string;
  }>;
}

/**
 * Detail view for a single recurring rule. Returns the same
 * metadata as `listRecurringSeries` + the next 30 future entries +
 * the last 10 (cancelled / completed / skipped) entries for context.
 */
export async function getRecurringSeriesDetail(
  db: ScheduleDb,
  orgId: string,
  recurringRuleId: string,
  options: { horizonMs?: number } = {}
): Promise<RecurringSeriesDetail | null> {
  const horizonMs = options.horizonMs ?? (Date.now() + 30 * 24 * 60 * 60 * 1000);
  const allRows = await db
    .select({
      ruleId: schema.scheduleEntries.recurringRuleId,
      buildingId: schema.scheduleEntries.buildingId,
      crewUserId: schema.scheduleEntries.crewUserId,
      id: schema.scheduleEntries.id,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      status: schema.scheduleEntries.status,
    })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        eq(schema.scheduleEntries.recurringRuleId, recurringRuleId)
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt));

  if (allRows.length === 0) return null;
  const first = allRows[0]!;
  const buildingId = first.buildingId;
  const crewUserId = first.crewUserId;
  let entryCount = 0;
  let activeEntryCount = 0;
  let firstStartAt = 0;
  let lastStartAt = 0;
  let nextStartAt: number | null = null;
  const daysOfWeek = new Set<number>();
  const upcoming: RecurringSeriesDetail['upcomingEntries'] = [];
  const recent: RecurringSeriesDetail['recentEntries'] = [];
  const now = Date.now();
  for (const r of allRows) {
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
    entryCount++;
    if (r.status === 'scheduled' || r.status === 'in_progress') {
      activeEntryCount++;
      if (startMs >= now && startMs <= horizonMs) {
        upcoming.push({ id: r.id, startAt: startMs, endAt: endMs, status: r.status });
      }
      if (startMs >= now && (nextStartAt === null || startMs < nextStartAt)) {
        nextStartAt = startMs;
      }
    }
    if (firstStartAt === 0 || startMs < firstStartAt) firstStartAt = startMs;
    if (startMs > lastStartAt) lastStartAt = startMs;
    daysOfWeek.add(new Date(startMs).getUTCDay());
  }
  // Most recent N (any status), for context.
  const sortedDesc = [...allRows].sort((a, b) => {
    const aMs = a.startAt instanceof Date ? a.startAt.getTime() : Number(a.startAt);
    const bMs = b.startAt instanceof Date ? b.startAt.getTime() : Number(b.startAt);
    return bMs - aMs;
  });
  for (const r of sortedDesc.slice(0, 10)) {
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
    recent.push({ id: r.id, startAt: startMs, endAt: endMs, status: r.status });
  }

  return {
    ruleId: recurringRuleId,
    buildingId,
    crewUserId,
    entryCount,
    activeEntryCount,
    firstStartAt,
    lastStartAt,
    nextStartAt,
    daysOfWeek: [...daysOfWeek].sort((a, b) => a - b),
    upcomingEntries: upcoming,
    recentEntries: recent,
  };
}
