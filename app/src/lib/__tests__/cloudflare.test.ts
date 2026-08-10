/**
 * Tests for the per-tenant Cloudflare API client (Path 3, DESIGN.md §10a.5).
 *
 * We inject a mock fetch so we can exercise every code path without
 * hitting the live CF API. The mock records the request URL + method
 * + body and returns a canned Response.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  verifyToken,
  getUserAccount,
  findZoneForDomain,
  addDnsRecord,
  listDnsRecords,
  deleteDnsRecord,
  mapResendRecordToCf,
} from '../cloudflare';
import type { CfFetch } from '../cloudflare';

type CapturedRequest = { url: string; init: RequestInit };
function makeFetchMock(responses: Array<{ match: (url: string, init: RequestInit) => boolean; response: Response }>): {
  fetch: CfFetch;
  captured: CapturedRequest[];
} {
  const captured: CapturedRequest[] = [];
  const fetchImpl: CfFetch = async (url, init) => {
    const u = typeof url === 'string' ? url : (url as URL).toString();
    const i = init ?? {};
    captured.push({ url: u, init: i });
    for (const r of responses) {
      if (r.match(u, i)) return r.response;
    }
    throw new Error(`No mock response for ${i.method ?? 'GET'} ${u}`);
  };
  return { fetch: fetchImpl, captured };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('cloudflare / verifyToken', () => {
  it('returns the token metadata on success', async () => {
    const { fetch, captured } = makeFetchMock([{
      match: (url) => url.endsWith('/user/tokens/verify'),
      response: jsonResponse({
        success: true,
        result: { id: 'tok-abc', status: 'active', expiresOn: '2027-01-01T00:00:00Z' },
      }),
    }]);
    const r = await verifyToken('cfut_x', fetch);
    expect(r.id).toBe('tok-abc');
    expect(r.status).toBe('active');
    expect(captured[0]!.init.method).toBe('GET');
    expect((captured[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer cfut_x');
  });

  it('throws on success:false (CF returns 200 with errors)', async () => {
    const { fetch } = makeFetchMock([{
      match: (url) => url.endsWith('/user/tokens/verify'),
      response: jsonResponse({
        success: false,
        errors: [{ code: 1000, message: 'Invalid API token' }],
      }),
    }]);
    await expect(verifyToken('bad', fetch)).rejects.toThrow(/Invalid API token/);
  });

  it('throws on non-2xx', async () => {
    const { fetch } = makeFetchMock([{
      match: () => true,
      response: new Response('Unauthorized', { status: 401 }),
    }]);
    await expect(verifyToken('bad', fetch)).rejects.toThrow(/401/);
  });
});

describe('cloudflare / getUserAccount', () => {
  it('returns the user id/email/name', async () => {
    const { fetch } = makeFetchMock([{
      match: (url) => url.endsWith('/user'),
      response: jsonResponse({
        success: true,
        result: { id: 'acct-123', email: 'op@example.com', name: 'Operator' },
      }),
    }]);
    const u = await getUserAccount('cfut_x', fetch);
    expect(u.id).toBe('acct-123');
    expect(u.email).toBe('op@example.com');
  });
});

describe('cloudflare / findZoneForDomain', () => {
  it('returns the first active zone', async () => {
    const { fetch } = makeFetchMock([{
      match: (url) => url.includes('/zones?'),
      response: jsonResponse({
        success: true,
        result: [
          { id: 'z1', name: 'moescleaning.com', status: 'pending', account: { id: 'a', name: 'A' }, nameServers: [], createdAt: '2024-01-01' },
          { id: 'z2', name: 'moescleaning.com', status: 'active', account: { id: 'a', name: 'A' }, nameServers: [], createdAt: '2024-01-01' },
        ],
      }),
    }]);
    const z = await findZoneForDomain('cfut_x', 'moescleaning.com', fetch);
    expect(z?.id).toBe('z2');
  });

  it('returns the first zone when none are active', async () => {
    const { fetch } = makeFetchMock([{
      match: () => true,
      response: jsonResponse({
        success: true,
        result: [
          { id: 'z1', name: 'moescleaning.com', status: 'pending', account: { id: 'a', name: 'A' }, nameServers: [], createdAt: '2024-01-01' },
        ],
      }),
    }]);
    const z = await findZoneForDomain('cfut_x', 'moescleaning.com', fetch);
    expect(z?.id).toBe('z1');
  });

  it('returns null when no zone exists', async () => {
    const { fetch } = makeFetchMock([{
      match: () => true,
      response: jsonResponse({ success: true, result: [] }),
    }]);
    expect(await findZoneForDomain('cfut_x', 'nope.com', fetch)).toBeNull();
  });
});

describe('cloudflare / addDnsRecord + listDnsRecords + deleteDnsRecord', () => {
  it('addDnsRecord POSTs to /zones/:id/dns_records with the right body', async () => {
    const { fetch, captured } = makeFetchMock([{
      match: (url) => url.includes('/zones/z1/dns_records') && !url.includes('?'),
      response: jsonResponse({
        success: true,
        result: { id: 'rec-1', type: 'TXT', name: 'resend._domainkey', content: 'v=DKIM1;', ttl: 1, proxied: false, createdOn: '2024-01-01', modifiedOn: '2024-01-01' },
      }),
    }]);
    const r = await addDnsRecord('cfut_x', 'z1', { type: 'TXT', name: 'resend._domainkey', content: 'v=DKIM1;', ttl: 1 }, fetch);
    expect(r.id).toBe('rec-1');
    expect(captured[0]!.init.method).toBe('POST');
    expect(JSON.parse(captured[0]!.init.body as string)).toEqual({
      type: 'TXT',
      name: 'resend._domainkey',
      content: 'v=DKIM1;',
      ttl: 1,
    });
  });

  it('listDnsRecords passes name + type as query params', async () => {
    const { fetch, captured } = makeFetchMock([{
      match: (url) => url.includes('/dns_records?'),
      response: jsonResponse({ success: true, result: [] }),
    }]);
    await listDnsRecords('cfut_x', 'z1', { name: 'resend._domainkey', type: 'TXT' }, fetch);
    const url = captured[0]!.url;
    expect(url).toContain('name=resend._domainkey');
    expect(url).toContain('type=TXT');
  });

  it('deleteDnsRecord hits DELETE on the record id', async () => {
    const { fetch, captured } = makeFetchMock([{
      match: () => true,
      response: jsonResponse({ success: true, result: { id: 'rec-1' } }),
    }]);
    await deleteDnsRecord('cfut_x', 'z1', 'rec-1', fetch);
    expect(captured[0]!.init.method).toBe('DELETE');
    expect(captured[0]!.url).toContain('/zones/z1/dns_records/rec-1');
  });
});

describe('cloudflare / mapResendRecordToCf', () => {
  it('maps a TXT record (value → content)', () => {
    expect(mapResendRecordToCf({
      type: 'TXT',
      name: 'resend._domainkey',
      value: 'v=DKIM1; k=rsa; p=abc',
      ttl: 'Auto',
      label: 'DKIM',
    })).toEqual({
      type: 'TXT',
      name: 'resend._domainkey',
      content: 'v=DKIM1; k=rsa; p=abc',
      ttl: 1,
    });
  });

  it('maps a CNAME record', () => {
    expect(mapResendRecordToCf({
      type: 'CNAME',
      name: 'send',
      value: 'send.resend.com',
      ttl: 'Auto',
    })).toEqual({
      type: 'CNAME',
      name: 'send',
      content: 'send.resend.com',
      ttl: 1,
    });
  });

  it('parses MX priority out of the value string', () => {
    expect(mapResendRecordToCf({
      type: 'MX',
      name: 'send',
      value: '10 feedback-smtp.us-east-1.amazonses.com',
      ttl: 'Auto',
    })).toEqual({
      type: 'MX',
      name: 'send',
      content: 'feedback-smtp.us-east-1.amazonses.com',
      priority: 10,
      ttl: 1,
    });
  });

  it('parses numeric TTL', () => {
    expect(mapResendRecordToCf({
      type: 'TXT',
      name: 'x',
      value: 'y',
      ttl: '3600',
    }).ttl).toBe(3600);
  });

  it('throws on unparseable MX value', () => {
    expect(() => mapResendRecordToCf({
      type: 'MX',
      name: 'send',
      value: 'no-priority-here',
      ttl: 'Auto',
    })).toThrow(/cannot parse MX value/);
  });
});
