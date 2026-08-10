/**
 * Per-tenant Cloudflare API client.
 *
 * Used by Path 3 of the multi-tenant email architecture (DESIGN.md
 * §10a.5) to talk to the operator's Cloudflare account using the
 * scoped API token they pasted in. Every function takes the token as
 * the first argument — no shared state, no env-global credentials.
 *
 * We use a small handful of CF API endpoints:
 *   - GET    /user/tokens/verify     — confirm the token is valid
 *   - GET    /zones?name=X           — find the zone for a domain
 *   - GET    /zones/:id              — get a single zone
 *   - POST   /zones/:id/dns_records  — add a DNS record
 *   - GET    /zones/:id/dns_records  — list DNS records (for resync)
 *   - DELETE /zones/:id/dns_records/:rid — remove a record
 *
 * Base URL: https://api.cloudflare.com/client/v4
 * Auth: `Authorization: Bearer <token>`.
 *
 * Why fetch directly instead of using a CF SDK: the Cloudflare
 * Node SDK is heavy (hundreds of KB, depends on Node APIs) and
 * not Workers-friendly. The five endpoints we need are trivial to
 * call with `fetch`. If we add more endpoints, revisit.
 *
 * For tests, the module accepts an optional `fetchImpl` parameter
 * so unit tests can inject a mocked fetch.
 */

import type { DnsRecord } from './email';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

export type CfFetch = typeof fetch;

export type CfZone = {
  id: string;
  name: string;
  /** "active" means the zone is set up and resolvable. "pending" means the
   *  nameservers haven't been switched yet. We only consider "active"
   *  zones as candidates for Path 3 — adding records to a pending zone
   *  means the records exist but the world can't see them. */
  status: 'active' | 'pending' | 'initializing' | 'moved' | 'deleted' | 'deactivated' | 'read only';
  account: { id: string; name: string };
  nameServers: string[];
  createdAt: string;
};

export type CfDnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX' | 'NS';

export type CfDnsRecord = {
  id: string;
  type: CfDnsRecordType;
  name: string;
  content: string;
  ttl: number;
  /** Proxied through CF (orange-cloud). Records Resend needs (DKIM,
   *  SPF, MX) should NOT be proxied — they must be raw DNS. We
   *  default to `proxied: false` when adding records. */
  proxied: boolean;
  priority?: number;
  createdOn: string;
  modifiedOn: string;
};

export type CfTokenVerify = {
  id: string;
  status: 'active' | 'disabled' | 'expired';
  /** ISO 8601 timestamp. CF does not let you read the token's
   *  permissions from this endpoint (security). We surface the
   *  expiry so the operator can see when the token rotates out. */
  expiresOn: string;
};

/**
 * Verify a CF API token. Calls `GET /user/tokens/verify` and
 * returns the token metadata. Throws on:
 *   - 401/403: token invalid, expired, or wrong scope
 *   - other non-2xx
 *
 * The CF endpoint returns 200 even for invalid tokens (with
 * `success: false, errors: [...]`). We check the `success` field
 * and throw if false.
 */
export async function verifyToken(
  token: string,
  fetchImpl: CfFetch = fetch,
): Promise<CfTokenVerify> {
  const res = await cfFetch(token, '/user/tokens/verify', { method: 'GET' }, fetchImpl);
  if (!res.ok) {
    throw new Error(`cloudflare: token verify ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    success: boolean;
    result?: CfTokenVerify;
    errors?: Array<{ code: number; message: string }>;
  };
  if (!json.success || !json.result) {
    const msg = (json.errors ?? []).map((e) => e.message).join('; ') || 'unknown error';
    throw new Error(`cloudflare: token invalid — ${msg}`);
  }
  return json.result;
}

/**
 * Get the authenticated user's account info. Used to surface the CF
 * account id the token belongs to (so the operator can confirm
 * "yes, this is my account"). Calls `GET /user` (Bearer auth).
 */
export async function getUserAccount(
  token: string,
  fetchImpl: CfFetch = fetch,
): Promise<{ id: string; email: string; name: string }> {
  const res = await cfFetch(token, '/user', { method: 'GET' }, fetchImpl);
  if (!res.ok) {
    throw new Error(`cloudflare: getUser ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    success: boolean;
    result?: { id: string; email: string; name: string };
    errors?: Array<{ code: number; message: string }>;
  };
  if (!json.success || !json.result) {
    const msg = (json.errors ?? []).map((e) => e.message).join('; ') || 'unknown error';
    throw new Error(`cloudflare: getUser failed — ${msg}`);
  }
  return json.result;
}

/**
 * Find the zone for a domain. Calls `GET /zones?name=X`. Returns
 * the first active zone matching `name`, or null if none.
 *
 * The "name" parameter is matched exactly (case-insensitive). If the
 * operator is on a CF for SaaS setup (custom hostname tenant), the
 * zone lookup is more complex — out of scope for v1.
 */
export async function findZoneForDomain(
  token: string,
  domain: string,
  fetchImpl: CfFetch = fetch,
): Promise<CfZone | null> {
  const params = new URLSearchParams({ name: domain.toLowerCase() });
  const res = await cfFetch(token, `/zones?${params.toString()}`, { method: 'GET' }, fetchImpl);
  if (!res.ok) {
    throw new Error(`cloudflare: listZones ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    success: boolean;
    result?: CfZone[];
    errors?: Array<{ code: number; message: string }>;
  };
  if (!json.success) {
    const msg = (json.errors ?? []).map((e) => e.message).join('; ') || 'unknown error';
    throw new Error(`cloudflare: listZones failed — ${msg}`);
  }
  const zones = json.result ?? [];
  // Prefer "active" zones. If none are active (e.g. the operator
  // hasn't switched nameservers yet), return the first one we got —
  // adding records still works locally, they'll just be invisible
  // to the world until the operator activates the zone. The UI can
  // warn about this.
  const active = zones.find((z) => z.status === 'active');
  if (active) return active;
  return zones[0] ?? null;
}

/**
 * Add a DNS record to a zone. Returns the created record (with the
 * assigned id). Throws on non-2xx.
 */
export async function addDnsRecord(
  token: string,
  zoneId: string,
  record: { type: CfDnsRecordType; name: string; content: string; ttl?: number; priority?: number },
  fetchImpl: CfFetch = fetch,
): Promise<CfDnsRecord> {
  const res = await cfFetch(
    token,
    `/zones/${encodeURIComponent(zoneId)}/dns_records`,
    { method: 'POST', json: record },
    fetchImpl,
  );
  if (!res.ok) {
    throw new Error(`cloudflare: addDnsRecord ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    success: boolean;
    result?: CfDnsRecord;
    errors?: Array<{ code: number; message: string }>;
  };
  if (!json.success || !json.result) {
    const msg = (json.errors ?? []).map((e) => e.message).join('; ') || 'unknown error';
    throw new Error(`cloudflare: addDnsRecord failed — ${msg}`);
  }
  return json.result;
}

/**
 * List DNS records for a zone. Optional filters `name` and `type`
 * are passed through to CF as query params.
 */
export async function listDnsRecords(
  token: string,
  zoneId: string,
  filters: { name?: string; type?: CfDnsRecordType } = {},
  fetchImpl: CfFetch = fetch,
): Promise<CfDnsRecord[]> {
  const params = new URLSearchParams();
  if (filters.name) params.set('name', filters.name);
  if (filters.type) params.set('type', filters.type);
  const path = `/zones/${encodeURIComponent(zoneId)}/dns_records${params.toString() ? `?${params.toString()}` : ''}`;
  const res = await cfFetch(token, path, { method: 'GET' }, fetchImpl);
  if (!res.ok) {
    throw new Error(`cloudflare: listDnsRecords ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    success: boolean;
    result?: CfDnsRecord[];
    errors?: Array<{ code: number; message: string }>;
  };
  if (!json.success) {
    const msg = (json.errors ?? []).map((e) => e.message).join('; ') || 'unknown error';
    throw new Error(`cloudflare: listDnsRecords failed — ${msg}`);
  }
  return json.result ?? [];
}

/**
 * Delete a DNS record by id. Throws on non-2xx.
 */
export async function deleteDnsRecord(
  token: string,
  zoneId: string,
  recordId: string,
  fetchImpl: CfFetch = fetch,
): Promise<void> {
  const res = await cfFetch(
    token,
    `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`,
    { method: 'DELETE' },
    fetchImpl,
  );
  if (!res.ok) {
    throw new Error(`cloudflare: deleteDnsRecord ${res.status} ${res.statusText}`);
  }
  // DELETE responses are 200 with { success: true, result: { id } }.
  // We don't care about the body.
  await res.json().catch(() => null);
}

// ============================================================================
// Resend → Cloudflare DNS record mapping
// ============================================================================
//
// Resend returns the records the operator must add in a specific
// format:
//   - TXT:    { type: "TXT",    name: "resend._domainkey", value: "v=DKIM1; k=rsa; p=..." }
//   - CNAME:  { type: "CNAME",  name: "send",                value: "send.resend.com" }
//   - MX:     { type: "MX",     name: "send",                value: "10 feedback-smtp.us-east-1.amazonses.com" }
//
// Cloudflare's API expects:
//   - TXT:    { type: "TXT",    name: "resend._domainkey", content: "...", ttl?: 1 }
//   - CNAME:  { type: "CNAME",  name: "send",                content: "...", ttl?: 1 }
//   - MX:     { type: "MX",     name: "send",                content: "host", priority: 10, ttl?: 1 }
//
// Differences:
//   1. CF uses `content`, Resend uses `value`.
//   2. CF requires MX priority as a separate field; Resend packs it
//      into the value string as `"<priority> <host>"`.
//   3. CF requires `ttl` (we use 1 = "auto" — same as Resend's
//      "Auto" string).
//
// Records Resend needs (DKIM, SPF, MX, return-path) MUST NOT be
// proxied through CF — they have to be raw DNS. We set
// `proxied: false` (which is the default for non-A/AAAA records
// in CF's API).

export type ResendToCfMapping = {
  type: CfDnsRecordType;
  name: string;
  content: string;
  ttl: number;
  priority?: number;
};

/**
 * Convert a Resend DnsRecord into a Cloudflare DNS record payload.
 * See the table above for field-level rationale.
 *
 * For MX records, the priority is parsed from the start of `value`
 * (e.g. "10 feedback-smtp.us-east-1.amazonses.com" → priority 10,
 * content "feedback-smtp.us-east-1.amazonses.com"). If we can't
 * parse a priority, we throw — CF will reject the call without
 * priority, so it's better to fail loudly here.
 *
 * Resend also tells us the desired TTL as a string ("Auto" or "3600").
 * We map "Auto" → 1 (CF's "auto" sentinel). Other strings we parse
 * as integers; if that fails, fall back to 1.
 */
export function mapResendRecordToCf(rec: DnsRecord): ResendToCfMapping {
  const ttl = parseTtl(rec.ttl);
  if (rec.type === 'MX') {
    const parsed = parseMxValue(rec.value);
    if (!parsed) {
      throw new Error(`cloudflare: cannot parse MX value "${rec.value}" — expected "<priority> <host>"`);
    }
    return { type: 'MX', name: rec.name, content: parsed.host, priority: parsed.priority, ttl };
  }
  return { type: rec.type, name: rec.name, content: rec.value, ttl };
}

function parseTtl(ttl: string | undefined): number {
  if (!ttl || ttl === 'Auto') return 1;
  const n = parseInt(ttl, 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function parseMxValue(value: string): { priority: number; host: string } | null {
  const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(value);
  if (!m) return null;
  const priority = parseInt(m[1]!, 10);
  const host = m[2]!;
  if (!Number.isFinite(priority) || priority < 0 || priority > 65535) return null;
  return { priority, host };
}

// ============================================================================
// Internal — typed fetch wrapper
// ============================================================================

type CfFetchOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  json?: unknown;
};

async function cfFetch(
  token: string,
  path: string,
  opts: CfFetchOptions,
  fetchImpl: CfFetch,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const init: RequestInit = { method: opts.method ?? 'GET', headers };
  if (opts.json !== undefined) {
    init.body = JSON.stringify(opts.json);
  }
  return fetchImpl(`${CF_API_BASE}${path}`, init);
}
