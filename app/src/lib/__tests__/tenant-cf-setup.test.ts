/**
 * Tests for the Path 3 orchestrator (DESIGN.md §10a.5).
 *
 * We mock the underlying CF + Resend clients AND the DB client
 * (via vi.mock at the top of the file — the only pattern that
 * works for ESM module exports). The mock DB exposes a small
 * Drizzle-shaped surface that lets each test seed an initial org
 * row + assert what the orchestrator persisted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Shared mock-DB holder ───
// Tests set the current org row via `setOrg(...)`. The mocked
// `getDb` returns a Drizzle-shaped object that reads/writes that
// single row.
type OrgRow = {
  id: string;
  resendDomainId: string | null;
  cfApiTokenEncrypted: string | null;
  cfAccountId: string | null;
  cfZoneId: string | null;
};
const currentOrg: OrgRow = {
  id: 'org1',
  resendDomainId: null,
  cfApiTokenEncrypted: null,
  cfAccountId: null,
  cfZoneId: null,
};
function setOrg(o: Partial<OrgRow>): void {
  Object.assign(currentOrg, o);
}
function resetOrg(): void {
  currentOrg.id = 'org1';
  currentOrg.resendDomainId = null;
  currentOrg.cfApiTokenEncrypted = null;
  currentOrg.cfAccountId = null;
  currentOrg.cfZoneId = null;
}

const mockDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [{ ...currentOrg }],
      }),
    }),
  }),
  update: () => ({
    set: (vals: Record<string, unknown>) => ({
      where: async () => {
        Object.assign(currentOrg, vals);
        return { success: true };
      },
    }),
  }),
};

// ─── Mock all the dependencies BEFORE importing the orchestrator ───
vi.mock('../cloudflare', async () => {
  const actual = await vi.importActual<typeof import('../cloudflare')>('../cloudflare');
  return {
    ...actual,
    verifyToken: vi.fn(),
    getUserAccount: vi.fn(),
    findZoneForDomain: vi.fn(),
    addDnsRecord: vi.fn(),
    listDnsRecords: vi.fn(),
  };
});

vi.mock('../email', async () => {
  const actual = await vi.importActual<typeof import('../email')>('../email');
  return {
    ...actual,
    addResendDomain: vi.fn(),
    getResendDomain: vi.fn(),
  };
});

vi.mock('../../db/client', async () => {
  // Pass through the real schema + drizzle helper so Drizzle's typed
  // selects can resolve columns. Only replace `getDb` to return our
  // fake DB.
  const actual = await vi.importActual<typeof import('../../db/client')>('../../db/client');
  return {
    ...actual,
    getDb: () => mockDb,
  } as unknown as typeof import('../../db/client');
});


import * as cf from '../cloudflare';
import * as email from '../email';
import { connectCloudflare, disconnectCloudflare, getPath3Status } from '../tenant-cf-setup';

const ENV_BASE = {
  RESEND_API_KEY: 're_test',
  TIDY_TENANT_SECRET_ENCRYPTION_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE==',
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  ASSETS: {} as Fetcher,
  // v2 M2+ H5.1 (2026-08-17) — the OrgRealtimeDO binding is a
  // required Env field. The tenant-cf-setup tests don't
  // exercise realtime, so we stub it. The `as never` bypasses
  // the contravariance check (the real Env requires
  // DurableObjectNamespace<OrgRealtimeDO>); the tenant-cf-setup
  // code never touches this binding.
  ORG_REALTIME: {} as never,
};

beforeEach(() => {
  resetOrg();
  vi.clearAllMocks();
});

describe('tenant-cf-setup / connectCloudflare', () => {
  it('happy path: verifies token, finds zone, adds records, persists', async () => {
    setOrg({ id: 'org1' });
    vi.mocked(cf.verifyToken).mockResolvedValue({ id: 'tok', status: 'active', expiresOn: '2027-01-01T00:00:00Z' });
    vi.mocked(cf.getUserAccount).mockResolvedValue({ id: 'acct-1', email: 'op@example.com', name: 'Op' });
    vi.mocked(cf.findZoneForDomain).mockResolvedValue({
      id: 'zone-1', name: 'moescleaning.com', status: 'active',
      account: { id: 'acct-1', name: 'Op' }, nameServers: [], createdAt: '2024-01-01',
    });
    vi.mocked(email.addResendDomain).mockResolvedValue({
      id: 'resend-dom-1', name: 'moescleaning.com', status: 'pending', region: 'us-east-1', createdAt: '2024-01-01',
      records: [
        { type: 'TXT', name: 'resend._domainkey', value: 'v=DKIM1; p=abc', ttl: 'Auto', label: 'DKIM' },
        { type: 'CNAME', name: 'send', value: 'send.resend.com', ttl: 'Auto', label: 'Send from' },
      ],
    });
    vi.mocked(cf.listDnsRecords).mockResolvedValue([]);
    vi.mocked(cf.addDnsRecord).mockResolvedValue({
      id: 'rec-1', type: 'TXT', name: 'resend._domainkey', content: 'v=DKIM1; p=abc', ttl: 1, proxied: false, createdOn: '2024-01-01', modifiedOn: '2024-01-01',
    });

    const result = await connectCloudflare(ENV_BASE, 'org1', 'cfut_test', 'moescleaning.com');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.zone.id).toBe('zone-1');
      expect(result.resendDomain.id).toBe('resend-dom-1');
      expect(result.recordsAdded).toBe(2);
      expect(result.recordsSkipped).toBe(0);
    }
    expect(currentOrg.cfAccountId).toBe('acct-1');
    expect(currentOrg.cfZoneId).toBe('zone-1');
    expect(currentOrg.cfApiTokenEncrypted).toBeTruthy();
    expect(currentOrg.resendDomainId).toBe('resend-dom-1');
  });

  it('returns token_invalid when the CF token is rejected', async () => {
    setOrg({ id: 'org1' });
    vi.mocked(cf.verifyToken).mockRejectedValue(new Error('401 Unauthorized'));

    const result = await connectCloudflare(ENV_BASE, 'org1', 'bad-token', 'moescleaning.com');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('token_invalid');
      expect(result.hint).toMatch(/Cloudflare rejected/);
    }
  });

  it('returns zone_not_found when no zone matches the domain', async () => {
    setOrg({ id: 'org1' });
    vi.mocked(cf.verifyToken).mockResolvedValue({ id: 'tok', status: 'active', expiresOn: '2027-01-01T00:00:00Z' });
    vi.mocked(cf.getUserAccount).mockResolvedValue({ id: 'acct-1', email: 'op@example.com', name: 'Op' });
    vi.mocked(cf.findZoneForDomain).mockResolvedValue(null);

    const result = await connectCloudflare(ENV_BASE, 'org1', 'cfut_test', 'notindns.com');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('zone_not_found');
      expect(result.hint).toMatch(/No zone found/);
    }
  });

  it('skips records that already exist in the zone', async () => {
    setOrg({ id: 'org1' });
    vi.mocked(cf.verifyToken).mockResolvedValue({ id: 'tok', status: 'active', expiresOn: '2027-01-01T00:00:00Z' });
    vi.mocked(cf.getUserAccount).mockResolvedValue({ id: 'acct-1', email: 'op@example.com', name: 'Op' });
    vi.mocked(cf.findZoneForDomain).mockResolvedValue({
      id: 'zone-1', name: 'moescleaning.com', status: 'active',
      account: { id: 'acct-1', name: 'Op' }, nameServers: [], createdAt: '2024-01-01',
    });
    vi.mocked(email.addResendDomain).mockResolvedValue({
      id: 'rd', name: 'moescleaning.com', status: 'pending', region: 'us', createdAt: '2024-01-01',
      records: [
        { type: 'TXT', name: 'resend._domainkey', value: 'v=DKIM1;', ttl: 'Auto' },
        { type: 'CNAME', name: 'send', value: 'send.resend.com', ttl: 'Auto' },
      ],
    });
    // TXT already exists with matching content → skip; CNAME doesn't → add.
    vi.mocked(cf.listDnsRecords).mockImplementation(async (_token, _zone, filters) => {
      if (filters && filters.type === 'TXT') {
        return [{
          id: 'existing-1', type: 'TXT', name: 'resend._domainkey',
          content: 'v=DKIM1;', ttl: 1, proxied: false, createdOn: '2024-01-01', modifiedOn: '2024-01-01',
        }];
      }
      return [];
    });
    vi.mocked(cf.addDnsRecord).mockResolvedValue({
      id: 'new-1', type: 'CNAME', name: 'send', content: 'send.resend.com',
      ttl: 1, proxied: false, createdOn: '2024-01-01', modifiedOn: '2024-01-01',
    });

    const result = await connectCloudflare(ENV_BASE, 'org1', 'cfut_test', 'moescleaning.com');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.recordsAdded).toBe(1);
      expect(result.recordsSkipped).toBe(1);
    }
    expect(cf.addDnsRecord).toHaveBeenCalledTimes(1);
  });

  it('reuses the existing Resend domain if resendDomainId is set', async () => {
    setOrg({ id: 'org1', resendDomainId: 'existing-rd' });
    vi.mocked(cf.verifyToken).mockResolvedValue({ id: 'tok', status: 'active', expiresOn: '2027-01-01T00:00:00Z' });
    vi.mocked(cf.getUserAccount).mockResolvedValue({ id: 'acct-1', email: 'op@example.com', name: 'Op' });
    vi.mocked(cf.findZoneForDomain).mockResolvedValue({
      id: 'zone-1', name: 'moescleaning.com', status: 'active',
      account: { id: 'acct-1', name: 'Op' }, nameServers: [], createdAt: '2024-01-01',
    });
    vi.mocked(email.getResendDomain).mockResolvedValue({
      id: 'existing-rd', name: 'moescleaning.com', status: 'verified', region: 'us', createdAt: '2024-01-01',
      records: [],
    });
    vi.mocked(cf.listDnsRecords).mockResolvedValue([]);

    const result = await connectCloudflare(ENV_BASE, 'org1', 'cfut_test', 'moescleaning.com');
    expect(result.ok).toBe(true);
    // addResendDomain should NOT have been called.
    expect(email.addResendDomain).not.toHaveBeenCalled();
    // getResendDomain should have been called with the existing id.
    expect(email.getResendDomain).toHaveBeenCalledWith(ENV_BASE, 'existing-rd');
  });
});

describe('tenant-cf-setup / disconnectCloudflare', () => {
  it('is idempotent when no token was stored', async () => {
    setOrg({ id: 'org1' });

    const result = await disconnectCloudflare(ENV_BASE, 'org1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cleared).toBe(false);
    }
  });
});

describe('tenant-cf-setup / getPath3Status', () => {
  it('returns connected=false when no token is stored', async () => {
    setOrg({ id: 'org1' });
    const status = await getPath3Status(ENV_BASE, 'org1');
    expect(status.connected).toBe(false);
    expect(status.zoneId).toBeNull();
    expect(status.resendStatus).toBeNull();
  });
});
