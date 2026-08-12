/**
 * Unit tests for the CRM helper (src/lib/crm.ts).
 *
 * PR K (§22.3) — `notifyWhiteGloveSignup` sends a day-0 ping to
 * the TidySuite team inbox (`tidy-test-account@proton.me`) for any org
 * that just signed up at Business or just converted to Business /
 * Corporate. We mock the db client + the Resend wrapper to verify
 * the gating, lookup, and send in isolation.
 *
 * What this test covers:
 *   - Tier gate (Free / Solo / Pro skip the ping; Business / Corporate fire it)
 *   - Org-not-found short-circuit
 *   - Owner-not-found short-circuit
 *   - The Resend send goes to the team inbox, not the operator
 *   - Subject line includes org name + orgId (so the team can
 *     dedupe double-sends)
 *   - Activity counts land in the body
 *   - The helper never throws — Resend failures return false
 *
 * What this test does NOT cover:
 *   - Real Resend delivery (integration concern)
 *   - The day-7 / day-30 check-ins (those live in `cron.ts`,
 *     exercised via integration)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Mocks — DB + Resend
// ============================================================================

type FakeRow = Record<string, unknown>;

interface MockState {
  orgRow: FakeRow | null;
  ownerRow: FakeRow | null;
  customerCount: number;
  bidCount: number;
  sentBidCount: number;
  customerNames: string[];
  sentEmails: Array<{ to: string; subject: string; body: string }>;
}

const mockState: MockState = {
  orgRow: null,
  ownerRow: null,
  customerCount: 0,
  bidCount: 0,
  sentBidCount: 0,
  customerNames: [],
  sentEmails: [],
};

// Mock the db client. We build a tiny fluent mock that handles
// the specific chain patterns the crm helper uses. The crm
// helper makes FIVE db.select calls in a fixed order:
//   1. org lookup       — cols {id, name, tier, trialEndsAt}, .from(orgs).where().limit(1)
//   2. owner lookup     — cols {id, name, email, forwardingEmail}, .from(members).innerJoin(user).where().orderBy().limit(1)
//   3. customers count  — cols {n: count()}, .from(customers).where()  (awaited directly, no .limit)
//   4. bids count       — cols {n: count()}, .from(bids).where()        (awaited directly, no .limit)
//   5. sent bids count  — cols {n: count()}, .from(bids).where()        (awaited directly, no .limit)
// The customerNames query only runs if customersCount > 0, and
// uses cols {name}, .from(customers).where().orderBy().limit(3).
//
// We dispatch by call order, not by column shape. Each call gets
// a builder whose terminal method (the one that returns a Promise
// when awaited) returns the right slice of mockState.

let callIndex = 0;
function buildSelect(): ReturnType<typeof vi.fn> {
  return vi.fn((_cols: unknown) => {
    const myIndex = callIndex;
    callIndex += 1;
    const builder: Record<string, unknown> = {};
    builder.from = vi.fn(() => builder);
    builder.innerJoin = vi.fn(() => builder);
    builder.where = vi.fn(() => builder);
    builder.orderBy = vi.fn(() => builder);
    builder.limit = vi.fn(() => {
      // The first two selects end with .limit(1); the count selects
      // don't, but they still destructure `await ...select.from.where`
      // — so we also need .where (or the chain end) to be a thenable
      // that resolves to the same array. The drizzle runtime makes
      // the chain awaitable; we mark .where AND .limit as thenable.
      return terminalFor(myIndex, 'limit');
    });
    // Make `.where(...)` itself thenable so the count queries
    // (which don't call .limit) can `await` it.
    builder.then = (resolve: (v: unknown) => void) => {
      return Promise.resolve(terminalFor(myIndex, 'then')).then(resolve);
    };
    return builder;
  });
}

function terminalFor(idx: number, terminal: 'limit' | 'then'): FakeRow[] {
  if (idx === 0) {
    // org lookup
    return mockState.orgRow ? [mockState.orgRow] : [];
  }
  if (idx === 1) {
    // owner lookup
    return mockState.ownerRow ? [mockState.ownerRow] : [];
  }
  if (idx === 2) return [{ n: mockState.customerCount }];
  if (idx === 3) return [{ n: mockState.bidCount }];
  if (idx === 4) return [{ n: mockState.sentBidCount }];
  if (idx === 5) {
    // customerNames query (only if customersCount > 0)
    return mockState.customerNames.map((n) => ({ name: n }));
  }
  return [];
}

const selectMock = buildSelect();

vi.mock('../../db/client', () => ({
  getDb: () => ({ select: selectMock }),
}));

// Mock the email wrapper. The real `trySendEmail` returns an
// `EmailResult` ({ id, provider }) or null. We capture every send
// for inspection and return a fake id. The signature is
// `Promise<EmailResult | null>` so the override has to match.
const trySendEmailMock = vi.fn(async (
  _env: unknown,
  msg: { to: string; subject: string; html: string; text: string }
): Promise<{ id: string; provider: 'cloudflare' | 'resend' } | null> => {
  mockState.sentEmails.push({ to: msg.to, subject: msg.subject, body: msg.text });
  return { id: 'msg_test_abc', provider: 'resend' };
});
vi.mock('../email', () => ({
  trySendEmail: (env: unknown, msg: unknown) =>
    trySendEmailMock(env as never, msg as never),
}));

import { notifyWhiteGloveSignup, _internal } from '../crm';
import type { Env } from '../env';

function makeEnv(): Env {
  return {
    DB: {} as D1Database,
    RESEND_API_KEY: 're_test_abc',
    RESEND_FROM: 'TidySuite <hello@tidyhq.app>',
  } as unknown as Env;
}

function resetMockState() {
  mockState.orgRow = null;
  mockState.ownerRow = null;
  mockState.customerCount = 0;
  mockState.bidCount = 0;
  mockState.sentBidCount = 0;
  mockState.customerNames = [];
  mockState.sentEmails = [];
  callIndex = 0;
  // Reset the selectMock to call index 0 again.
  selectMock.mockClear();
  trySendEmailMock.mockClear();
}

beforeEach(() => {
  resetMockState();
});

// ============================================================================
// Tests
// ============================================================================

describe('notifyWhiteGloveSignup (PR K, §22.3)', () => {
  it('returns false and skips the send when the org does not exist', async () => {
    mockState.orgRow = null;
    const ok = await notifyWhiteGloveSignup('org_missing', makeEnv());
    expect(ok).toBe(false);
    expect(mockState.sentEmails.length).toBe(0);
  });

  it('returns false for non-Business tiers (Free, Solo, Pro) without sending', async () => {
    mockState.orgRow = {
      id: 'org_free', name: 'Free Co.', tier: 'free', trialEndsAt: new Date(),
    };
    const ok = await notifyWhiteGloveSignup('org_free', makeEnv());
    expect(ok).toBe(false);
    expect(mockState.sentEmails.length).toBe(0);
  });

  it('returns true and sends to the TidySuite team inbox for a Business org', async () => {
    mockState.orgRow = {
      id: 'org_abc', name: 'Acme Cleaning Co.', tier: 'business',
      trialEndsAt: new Date('2026-08-24T00:00:00.000Z'),
    };
    mockState.ownerRow = {
      id: 'user_1', name: 'Morgan', email: 'morgan@acme.com',
      forwardingEmail: 'operator@example.com',
    };
    mockState.customerCount = 3;
    mockState.bidCount = 2;
    mockState.sentBidCount = 1;
    mockState.customerNames = ['Tower 1', 'Tower 2', 'Tower 3'];

    const ok = await notifyWhiteGloveSignup('org_abc', makeEnv());
    expect(ok).toBe(true);
    expect(mockState.sentEmails.length).toBe(1);

    const sent = mockState.sentEmails[0]!;
    expect(sent.to).toBe(_internal.MOPHEUS_TEAM_INBOX);
    expect(sent.to).toBe('tidy-test-account@proton.me');
    expect(sent.subject).toContain('[Tidy white-glove] new Business signup:');
    expect(sent.subject).toContain('Acme Cleaning Co.');
    expect(sent.subject).toContain('org_abc');
    expect(sent.body).toContain('Morgan');
    expect(sent.body).toContain('morgan@acme.com');
    expect(sent.body).toContain('operator@example.com');
    expect(sent.body).toContain('3 customers');
    expect(sent.body).toContain('1 sent bid');
    expect(sent.body).toContain('Tower 1');
  });

  it('handles zero-activity state in the body', async () => {
    mockState.orgRow = {
      id: 'org_new', name: 'New Co.', tier: 'business',
      trialEndsAt: new Date('2026-08-24T00:00:00.000Z'),
    };
    mockState.ownerRow = {
      id: 'user_1', name: 'A', email: 'a@b.com', forwardingEmail: null,
    };
    mockState.customerCount = 0;
    mockState.bidCount = 0;
    mockState.sentBidCount = 0;

    const ok = await notifyWhiteGloveSignup('org_new', makeEnv());
    expect(ok).toBe(true);
    const sent = mockState.sentEmails[0]!;
    expect(sent.body).toContain('no customers, no sent bids yet');
    expect(sent.body).not.toContain('Forwarding:');
  });

  it('treats Corporate the same as Business (future-proof)', async () => {
    mockState.orgRow = {
      id: 'org_corp', name: 'Corp', tier: 'corporate',
      trialEndsAt: new Date('2026-09-01T00:00:00.000Z'),
    };
    mockState.ownerRow = {
      id: 'u', name: 'C', email: 'c@d.com', forwardingEmail: null,
    };
    mockState.customerCount = 0;
    mockState.bidCount = 0;
    mockState.sentBidCount = 0;

    const ok = await notifyWhiteGloveSignup('org_corp', makeEnv());
    expect(ok).toBe(true);
    expect(mockState.sentEmails[0]!.to).toBe('tidy-test-account@proton.me');
  });

  it('returns false (and does not throw) when the org has no owner', async () => {
    mockState.orgRow = {
      id: 'org_x', name: 'X', tier: 'business',
      trialEndsAt: new Date(),
    };
    mockState.ownerRow = null;
    const ok = await notifyWhiteGloveSignup('org_x', makeEnv());
    expect(ok).toBe(false);
    expect(mockState.sentEmails.length).toBe(0);
  });

  it('returns false (and does not throw) when Resend fails', async () => {
    mockState.orgRow = {
      id: 'org_y', name: 'Y', tier: 'business',
      trialEndsAt: new Date(),
    };
    mockState.ownerRow = {
      id: 'u', name: 'Y', email: 'y@z.com', forwardingEmail: null,
    };
    mockState.customerCount = 0;
    mockState.bidCount = 0;
    mockState.sentBidCount = 0;
    trySendEmailMock.mockImplementationOnce(async () => null);

    const ok = await notifyWhiteGloveSignup('org_y', makeEnv());
    expect(ok).toBe(false);
  });
});
