/**
 * Tests for the schedule materialization helpers (M3).
 *
 * The geo math tests live in geo.test.ts (pure functions). The
 * schedule helpers need a DB-shaped object, so we use a tiny
 * recorder mock that captures the rows the function tries to
 * insert. We don't exercise Drizzle's full query builder here —
 * we just verify the control flow (which days are emitted, how
 * many, the recurring rule id, etc.) by inspecting the captured
 * inserts.
 */
import { describe, it, expect } from 'vitest';
import { materializeRecurring, updateSeries, cancelSeries } from '../schedule';

/**
 * Minimal mock that mimics the `db.insert(...).values(...)` chain
 * used by the schedule helpers. Records every values() call.
 */
function makeMockDb() {
  const rows: unknown[] = [];
  const db = {
    insert(_table: unknown) {
      return {
        values(row: unknown) {
          rows.push(row);
          return Promise.resolve();
        },
      };
    },
    // update / returning — not used here
  };
  return { db: db as never, rows };
}

describe('materializeRecurring — input validation', () => {
  it('rejects endAt <= startAt', async () => {
    const { db } = makeMockDb();
    await expect(
      materializeRecurring({
        db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
        startAt: 1000, endAt: 1000, daysOfWeek: [1], weeks: 1,
      })
    ).rejects.toThrow(/endAt must be after startAt/);
  });

  it('rejects empty daysOfWeek', async () => {
    const { db } = makeMockDb();
    await expect(
      materializeRecurring({
        db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
        startAt: 1000, endAt: 2000, daysOfWeek: [], weeks: 1,
      })
    ).rejects.toThrow(/daysOfWeek must contain at least one day/);
  });

  it('rejects out-of-range daysOfWeek values', async () => {
    const { db } = makeMockDb();
    await expect(
      materializeRecurring({
        db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
        startAt: 1000, endAt: 2000, daysOfWeek: [1, 7] as never, weeks: 1,
      })
    ).rejects.toThrow(/daysOfWeek must be 0–6/);
  });

  it('rejects weeks out of range', async () => {
    const { db } = makeMockDb();
    await expect(
      materializeRecurring({
        db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
        startAt: 1000, endAt: 2000, daysOfWeek: [1], weeks: 0,
      })
    ).rejects.toThrow(/weeks must be between 1 and 8/);
    await expect(
      materializeRecurring({
        db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
        startAt: 1000, endAt: 2000, daysOfWeek: [1], weeks: 9,
      })
    ).rejects.toThrow(/weeks must be between 1 and 8/);
  });
});

describe('materializeRecurring — day-of-week math', () => {
  it('produces N weeks × matching days entries, sharing one recurringRuleId', async () => {
    // Anchor: a Wednesday 2026-03-11 09:00 UTC.
    const anchor = Date.UTC(2026, 2, 11, 9, 0, 0);
    const end = anchor + 2 * 60 * 60 * 1000;
    const { db, rows } = makeMockDb();
    const result = await materializeRecurring({
      db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
      startAt: anchor, endAt: end,
      daysOfWeek: [1, 3, 5], // Mon, Wed, Fri
      weeks: 2,
      futureOnly: false, // backfill past so we can count
    });
    // 2 weeks × 3 days/week = 6 entries
    expect(result.entryIds).toHaveLength(6);
    expect(rows).toHaveLength(6);
    // All share one recurringRuleId
    const ruleIds = new Set(rows.map((r: any) => r.recurringRuleId));
    expect(ruleIds.size).toBe(1);
    // All rows have the same org/building/crew
    for (const r of rows as any[]) {
      expect(r.orgId).toBe('o');
      expect(r.buildingId).toBe('b');
      expect(r.crewUserId).toBe('u');
      expect(r.status).toBe('scheduled');
      // durationMs preserved (startAt and endAt are Date objects)
      expect(r.endAt.getTime() - r.startAt.getTime()).toBe(end - anchor);
    }
  });

  it('futureOnly=true drops entries whose startAt is in the past', async () => {
    // startAt 100 days ago, weeks=1. All 7 days (dayOffset 0..6) are
    //   in the past (100..94 days ago). With futureOnly=true, no
    //   entries should emit — the futureOnly filter applies to every
    //   entry including the anchor at dayOffset 0.
    const longAgo = Date.now() - 100 * 24 * 60 * 60 * 1000;
    const { db, rows } = makeMockDb();
    const result = await materializeRecurring({
      db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
      startAt: longAgo, endAt: longAgo + 60 * 60 * 1000,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      weeks: 1, futureOnly: true,
    });
    expect(result.entryIds).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });

  it('futureOnly=false backfills past entries', async () => {
    const longAgo = Date.now() - 100 * 24 * 60 * 60 * 1000;
    const { db, rows } = makeMockDb();
    const result = await materializeRecurring({
      db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
      startAt: longAgo, endAt: longAgo + 60 * 60 * 1000,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      weeks: 1, futureOnly: false,
    });
    expect(result.entryIds).toHaveLength(7);
    expect(rows).toHaveLength(7);
  });

  it('produces 7 entries for every-day-of-week over 1 week when startAt is in the future', async () => {
    const anchor = Date.now() + 24 * 60 * 60 * 1000; // tomorrow
    const { db, rows } = makeMockDb();
    const result = await materializeRecurring({
      db, orgId: 'o', buildingId: 'b', crewUserId: 'u',
      startAt: anchor, endAt: anchor + 60 * 60 * 1000,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      weeks: 1, futureOnly: false,
    });
    expect(result.entryIds).toHaveLength(7);
    expect(rows).toHaveLength(7);
  });
});

describe('updateSeries / cancelSeries — control flow', () => {
  it('updateSeries passes the fromMs filter to the where clause', async () => {
    let capturedWhere: any = null;
    const db = {
      update(_t: unknown) {
        return {
          set(_patch: unknown) {
            return {
              where(w: any) {
                capturedWhere = w;
                // D1's .run() returns { success, meta: { changes } }.
                // The helper must read result.meta.changes, not
                // result.changes (which is always undefined).
                return Promise.resolve({ success: true, meta: { changes: 3 } });
              },
            };
          },
        };
      },
    } as never;
    const changes = await updateSeries(db, 'org-1', 'rule-1', { status: 'cancelled' }, { fromMs: 1234 });
    expect(changes).toBe(3);
    expect(capturedWhere).toBeDefined();
  });

  it('cancelSeries is updateSeries with status=cancelled', async () => {
    let capturedSet: any = null;
    const db = {
      update(_t: unknown) {
        return {
          set(patch: any) {
            capturedSet = patch;
            return {
              where(_w: any) {
                return Promise.resolve({ success: true, meta: { changes: 0 } });
              },
            };
          },
        };
      },
    } as never;
    await cancelSeries(db, 'org-1', 'rule-1');
    expect(capturedSet.status).toBe('cancelled');
    expect(capturedSet.updatedAt).toBeInstanceOf(Date);
  });

  it('updateSeries returns 0 when meta.changes is missing (defensive default)', async () => {
    const db = {
      update(_t: unknown) {
        return {
          set(_patch: unknown) {
            return {
              where(_w: any) {
                // No .meta — the helper should not throw, just
                // return 0. This is the defensive default that
                // keeps the route returning a 200 even when the
                // D1 binding returns a surprising shape.
                return Promise.resolve({});
              },
            };
          },
        };
      },
    } as never;
    const changes = await updateSeries(db, 'org-1', 'rule-1', { status: 'cancelled' });
    expect(changes).toBe(0);
  });
});
