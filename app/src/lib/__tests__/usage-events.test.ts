/**
 * Unit tests for the trial health score + PR D rollup helpers
 * (src/lib/usage-events.ts).
 *
 * We don't have a real D1 in tests, so we mock the db client and verify
 * the health-score logic in isolation. The integration tests (real D1
 * via `pnpm dev` smoke tests) cover the full wiring.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the db client so the helper functions think they have a real D1.
// We return a deterministic set of usage events, plus a switchable
// `existingRollupRow` for the upsert path.
type MockRow = { type: string; userId: string; createdAt: Date };
const mockRows: MockRow[] = [];
let existingRollupRow: { id: string; counts: Record<string, number>; activeUsers: string[]; healthScore: number } | null = null;
let insertedRollup: Record<string, unknown> | null = null;
let updatedRollupCount = 0;

const select = vi.fn(() => ({
  from: vi.fn(() => ({
    where: vi.fn(() => Promise.resolve(mockRows)),
    innerJoin: vi.fn(() => ({
      where: vi.fn(() => Promise.resolve(mockRows)),
    })),
  })),
}));

// The rollup helpers use a more complex chain: .select().from().where().limit(1)
// for the "find existing rollup" path. We need to dispatch by call
// order — first call is the aggregateDay select, second is the
// existing-rollup select, third is the insert.
let selectCallIndex = 0;
const selectMock = vi.fn((_cols: unknown) => {
  const myIndex = selectCallIndex;
  selectCallIndex += 1;
  const builder: Record<string, unknown> = {};
  builder.from = vi.fn(() => builder);
  builder.innerJoin = vi.fn(() => builder);
  builder.where = vi.fn(() => builder);
  builder.orderBy = vi.fn(() => builder);
  builder.limit = vi.fn(() => {
    return Promise.resolve(terminalFor(myIndex));
  });
  // Some chains don't call .limit (just .where), so make .where
  // itself thenable for the aggregateDay path.
  builder.then = (resolve: (v: unknown) => void) => {
    return Promise.resolve(terminalFor(myIndex)).then(resolve);
  };
  return builder;
});

function terminalFor(idx: number): MockRow[] | { id: string; counts: Record<string, number>; activeUsers: string[]; healthScore: number }[] {
  // index 0: aggregateDay (returns usage_events rows)
  // index 1: getOrCreateDailyRollup existing-rollup select
  if (idx === 0) return mockRows;
  if (idx === 1) {
    return existingRollupRow
      ? [{ ...existingRollupRow }]
      : [];
  }
  return [];
}

vi.mock('../../db/client', () => ({
  getDb: () => ({
    select: selectMock,
    // Insert / update are called by the upsert path. We capture
    // the values for inspection.
    insert: vi.fn((_table: unknown) => ({
      values: vi.fn((v: Record<string, unknown>) => {
        insertedRollup = v;
        return Promise.resolve();
      }),
    })),
    update: vi.fn((_table: unknown) => ({
      set: vi.fn((_v: Record<string, unknown>) => ({
        where: vi.fn(() => {
          updatedRollupCount += 1;
          return Promise.resolve();
        }),
      })),
    })),
  }),
}));

const fakeEnv = {} as D1Database;

import {
  computeTrialHealth,
  aggregateDay,
  getOrCreateDailyRollup,
  formatDayKey,
  type UsageEventType,
} from '../usage-events';

function setMockEvents(events: Array<{ type: UsageEventType; userId: string; ageDays: number }>) {
  const now = Date.now();
  mockRows.length = 0;
  for (const e of events) {
    mockRows.push({
      type: e.type,
      userId: e.userId,
      createdAt: new Date(now - e.ageDays * 24 * 60 * 60 * 1000),
    });
  }
}

beforeEach(() => {
  mockRows.length = 0;
  existingRollupRow = null;
  insertedRollup = null;
  updatedRollupCount = 0;
  selectCallIndex = 0;
  selectMock.mockClear();
});

describe('computeTrialHealth', () => {
  it('returns 0 with no events', async () => {
    setMockEvents([]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.score).toBe(0);
    expect(h.bucket).toBe('at_risk');
    expect(h.activeUserCount).toBe(0);
  });

  it('awards 25 for profile_created', async () => {
    setMockEvents([{ type: 'profile_created', userId: 'u1', ageDays: 1 }]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.score).toBe(25);
    expect(h.bucket).toBe('at_risk'); // < 30
  });

  it('engaged bucket at 30–69', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 1 }, // 25
      { type: 'login_returned', userId: 'u1', ageDays: 1 }, // 10
    ]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.score).toBe(35);
    expect(h.bucket).toBe('engaged');
  });

  it('convert-ready at 70+', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 1 }, // 25
      { type: 'bid_created', userId: 'u1', ageDays: 1 }, // 25
      { type: 'bid_pdf_generated', userId: 'u1', ageDays: 1 }, // 20
      { type: 'login_returned', userId: 'u1', ageDays: 1 }, // 10
    ]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.score).toBe(80);
    expect(h.bucket).toBe('convert_ready');
  });

  it('caps at 100', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_pdf_generated', userId: 'u1', ageDays: 0 },
      { type: 'bid_shared', userId: 'u1', ageDays: 0 },
      { type: 'bid_status_changed', userId: 'u1', ageDays: 0 },
      { type: 'customer_created', userId: 'u1', ageDays: 0 },
      { type: 'building_created', userId: 'u1', ageDays: 0 },
      { type: 'login_returned', userId: 'u1', ageDays: 0 },
    ]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    // Sum = 25+25+20+15+15+15+15+10 = 140
    expect(h.score).toBe(100);
  });

  it('counts active users correctly', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 1 },
      { type: 'bid_created', userId: 'u2', ageDays: 1 },
      { type: 'bid_created', userId: 'u1', ageDays: 1 },
    ]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.activeUserCount).toBe(2);
  });

  it('returns counts per type', async () => {
    setMockEvents([
      { type: 'bid_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u2', ageDays: 0 },
      { type: 'bid_created', userId: 'u3', ageDays: 0 },
    ]);
    const h = await computeTrialHealth(fakeEnv, 'org_x');
    expect(h.counts.bid_created).toBe(3);
  });
});

// ============================================================================
// PR D (§17.4) — daily rollup helpers
// ============================================================================

describe('formatDayKey', () => {
  it('formats a Date as YYYY-MM-DD in UTC', () => {
    const d = new Date(Date.UTC(2026, 7, 10, 14, 30, 0)); // Aug 10, 2026 14:30 UTC
    expect(formatDayKey(d)).toBe('2026-08-10');
  });
  it('zero-pads single-digit month and day', () => {
    const d = new Date(Date.UTC(2026, 0, 5, 0, 0, 0)); // Jan 5, 2026
    expect(formatDayKey(d)).toBe('2026-01-05');
  });
});

describe('aggregateDay (PR D)', () => {
  it('returns empty counts + score=0 for an org with no events that day', async () => {
    setMockEvents([]);
    const r = await aggregateDay(fakeEnv, 'org_x', '2026-08-10');
    expect(r.counts).toEqual({});
    expect(r.activeUsers).toEqual([]);
    expect(r.healthScore).toBe(0);
  });

  it('aggregates counts per type, distinct active users, and a daily health score', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u2', ageDays: 0 },
      { type: 'bid_pdf_generated', userId: 'u2', ageDays: 0 },
    ]);
    const r = await aggregateDay(fakeEnv, 'org_x', '2026-08-10');
    expect(r.counts.profile_created).toBe(1);
    expect(r.counts.bid_created).toBe(2);
    expect(r.counts.bid_pdf_generated).toBe(1);
    // 2 distinct users
    expect(r.activeUsers.sort()).toEqual(['u1', 'u2']);
    // 25 (profile) + 25 (bid) + 20 (pdf) = 70 → convert_ready score
    expect(r.healthScore).toBe(70);
  });
});

describe('getOrCreateDailyRollup (PR D)', () => {
  it('inserts a new row when no rollup exists for the (org, day)', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u1', ageDays: 0 },
    ]);
    existingRollupRow = null;
    const r = await getOrCreateDailyRollup(fakeEnv, 'org_x', '2026-08-10');
    expect(r.created).toBe(true);
    expect(r.counts.profile_created).toBe(1);
    expect(r.counts.bid_created).toBe(1);
    expect(updatedRollupCount).toBe(0);
    expect(insertedRollup).not.toBeNull();
    expect((insertedRollup as { date: string }).date).toBe('2026-08-10');
    expect((insertedRollup as { orgId: string }).orgId).toBe('org_x');
  });

  it('updates the existing row in place when one already exists (idempotent re-run)', async () => {
    setMockEvents([
      { type: 'profile_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_created', userId: 'u1', ageDays: 0 },
      { type: 'bid_pdf_generated', userId: 'u1', ageDays: 0 },
    ]);
    existingRollupRow = {
      id: 'rollup_existing',
      counts: { profile_created: 1 },  // stale — re-aggregation should overwrite
      activeUsers: ['u1'],
      healthScore: 25,
    };
    const r = await getOrCreateDailyRollup(fakeEnv, 'org_x', '2026-08-10');
    expect(r.created).toBe(false);
    expect(r.id).toBe('rollup_existing');
    expect(r.counts.bid_created).toBe(1);
    expect(r.counts.bid_pdf_generated).toBe(1);
    // The update path was taken, not insert.
    expect(updatedRollupCount).toBe(1);
    expect(insertedRollup).toBeNull();
  });
});
