/**
 * Unit tests for the trial health score (src/lib/usage-events.ts).
 *
 * We don't have a real D1 in tests, so we mock the db client and verify
 * the health-score logic in isolation. The integration tests (real D1
 * via `pnpm dev` smoke tests) cover the full wiring.
 */
import { describe, it, expect, vi } from 'vitest';

// Mock the db client so the `computeTrialHealth` function thinks it has
// a real D1. We return a deterministic set of usage events.
const mockRows: Array<{ type: string; userId: string; createdAt: Date }> = [];
const select = vi.fn(() => ({
  from: vi.fn(() => ({
    where: vi.fn(() => Promise.resolve(mockRows)),
  })),
}));

vi.mock('../../db/client', () => ({
  getDb: () => ({ select }),
}));

// We need a real D1Database type for the type checker, but the mock
// satisfies the interface. Pass a structural cast.
const fakeEnv = {} as D1Database;

import { computeTrialHealth, type UsageEventType } from '../usage-events';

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
