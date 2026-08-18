/**
 * v2 M2+ H1.1 (2026-08-17) — tests for the CF Access session middleware.
 *
 * Per DB-HARDEN.md §8.3.1 (H1.1 spec — CF Access SAML SSO for org members).
 * The middleware is the gate between "user has a CF_Authorization
 * cookie" and "Tidy recognizes them as SAML'd." A wrong decode =
 * either we let untrusted users in (security hole) or we lock out
 * legitimate SSO users (login loop).
 *
 * These tests cover:
 *   1. The cookie decoder handles valid / malformed / expired JWTs.
 *   2. The lookup function returns the user + org when the aud
 *      matches a configured CF Access app and the email is in
 *      the org's member list.
 *   3. The lookup function returns null when the email is not in
 *      the member list (the "invite first" security model).
 *   4. The lookup function returns null when the aud doesn't
 *      match a configured CF Access app.
 *   5. The lookup function lowercases the email before matching
 *      (case-insensitive).
 *
 * The middleware (cfAccessMiddleware) is a thin wrapper over the
 * lookup function; we test the lookup function directly. The DB
 * is mocked with a chainable Proxy — see `buildMockDb` below.
 */

import { describe, it, expect } from 'vitest';
import {
  decodeCfAccessCookie,
  lookupCfAccessUser,
  isCfAccessAuthenticated,
} from '../cf-access';
import type { SessionUser } from '../../lib/auth-middleware';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/**
 * Build a base64url-encoded JWT payload (no signature).
 * Format: header.payload.signature
 */
function makeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const body = btoa(JSON.stringify(payload))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${body}.fake-signature`;
}

/**
 * Build a mock Drizzle DB that returns the queued responses in
 * order. The 3 queries (ssoConfig, member, user) are queued at
 * build time.
 *
 * The Drizzle query pattern:
 *   db.select().from(table).where(cond).innerJoin(...).where(...).limit(1)
 *
 * Each chained call returns a "thenable builder" — it has
 * `.from()`, `.where()`, etc. as functions, AND it's a Promise
 * (awaiting it resolves the rows). The mock models this with a
 * thenable object whose chainable methods all return `self`.
 */
function buildMockDb(responses: unknown[][]): any {
  let callIndex = 0;
  const makeBuilder = () => {
    const rows = responses[callIndex] ?? [];
    callIndex += 1;
    // The builder is a Promise-like (has `then`) AND has chainable
    // methods. When awaited, the `then` resolves with `rows`.
    const builder: any = {
      then: (resolveFn: (v: unknown) => void) => resolveFn(rows),
      catch: () => builder,
      finally: () => builder,
    };
    // All chainable methods return the same builder (so further
    // chains like `.where(...).innerJoin(...)` all return the
    // same awaitable that resolves with `rows`).
    builder.from = () => builder;
    builder.where = () => builder;
    builder.innerJoin = () => builder;
    builder.leftJoin = () => builder;
    builder.rightJoin = () => builder;
    builder.fullJoin = () => builder;
    builder.limit = () => builder;
    builder.offset = () => builder;
    builder.orderBy = () => builder;
    builder.groupBy = () => builder;
    builder.having = () => builder;
    return builder;
  };
  return {
    select: () => makeBuilder(),
    insert: () => makeBuilder(),
    update: () => makeBuilder(),
    delete: () => makeBuilder(),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('decodeCfAccessCookie', () => {
  it('decodes a valid JWT payload', () => {
    const jwt = makeJwt({
      aud: 'app-aud-123',
      email: '[email protected]',
      sub: 'user-123',
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const result = decodeCfAccessCookie(jwt);
    expect(result).not.toBeNull();
    expect(result!.aud).toBe('app-aud-123');
    expect(result!.email).toBe('[email protected]');
  });

  it('returns null for a missing cookie', () => {
    expect(decodeCfAccessCookie(undefined)).toBeNull();
    expect(decodeCfAccessCookie('')).toBeNull();
  });

  it('returns null for a malformed JWT (wrong number of parts)', () => {
    expect(decodeCfAccessCookie('only.two')).toBeNull();
    expect(decodeCfAccessCookie('not.a.jwt.at.all')).toBeNull();
    expect(decodeCfAccessCookie('a.b.c.d')).toBeNull();
  });

  it('returns null for an expired JWT', () => {
    const jwt = makeJwt({
      aud: 'app-aud',
      email: '[email protected]',
      exp: Math.floor(Date.now() / 1000) - 60, // expired 1 min ago
    });
    expect(decodeCfAccessCookie(jwt)).toBeNull();
  });

  it('returns null for garbage payload (non-JSON)', () => {
    const garbage = btoa('not json at all').replace(/=/g, '');
    expect(decodeCfAccessCookie(`header.${garbage}.sig`)).toBeNull();
  });
});

describe('lookupCfAccessUser', () => {
  // v3: the lookup now reads from `org_sso_idp` (not
  // `org_sso_config`). The first query is the IdP by aud. The
  // second query (NEW in v3) is the sso_enabled flag from
  // `org_sso_config`. The third + fourth queries are the
  // member + user (unchanged from v1).
  const idpRow = {
    id: 'idp-row-1',
    orgId: 'org-123',
    idpPriority: 0,
    cfAccessAppId: 'app-abc',
    cfAccessAud: 'app-aud-123',
    idpEntityId: 'https://idp.example.com',
    idpSsoUrl: 'https://idp.example.com/sso',
    idpCertificate: '-----BEGIN CERTIFICATE-----\nxxx\n-----END CERTIFICATE-----',
    idpMetadataXml: '<xml/>',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const ssoConfig = {
    orgId: 'org-123',
    ssoEnabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const member = { userId: 'user-456', orgId: 'org-123', role: 'admin' };
  const user = {
    id: 'user-456',
    email: '[email protected]',
    name: 'Test User',
    image: null,
  };

  // v3: the lookup now takes env (for the audit log write). We
  // use a minimal env object — recordEvent's mock-DB error path
  // is best-effort and silently swallows the error, so the
  // lookup continues normally.
  const testEnv = { DB: {} as any } as any;

  it('returns the user + org when aud matches and email is in the member list', async () => {
    // v3: 4 queries (idp by aud, sso_config by orgId, member by
    // email, user by id) + the audit log write (best-effort).
    const db = buildMockDb([[idpRow], [ssoConfig], [member], [user]]);
    const result = await lookupCfAccessUser(db, testEnv, 'app-aud-123', '[email protected]');
    expect(result).not.toBeNull();
    expect(result!.user.email).toBe('[email protected]');
    expect(result!.user.id).toBe('user-456');
    expect(result!.orgId).toBe('org-123');
    expect(result!.idp.idpPriority).toBe(0);
  });

  it('returns null when the email is not in the org member list', async () => {
    const db = buildMockDb([[idpRow], [ssoConfig], [], []]);
    const result = await lookupCfAccessUser(db, testEnv, 'app-aud-123', '[email protected]');
    expect(result).toBeNull();
  });

  it('returns null when the aud does not match a configured CF Access app', async () => {
    const db = buildMockDb([[], [], [], []]);
    const result = await lookupCfAccessUser(db, testEnv, 'unknown-aud', '[email protected]');
    expect(result).toBeNull();
  });

  it('lowercases the email before matching (case-insensitive)', async () => {
    // The IdP might send [email protected]; the DB has the lowercase.
    // The lookup function should match.
    const db = buildMockDb([[idpRow], [ssoConfig], [member], [user]]);
    const result = await lookupCfAccessUser(db, testEnv, 'app-aud-123', '[email protected]');
    expect(result).not.toBeNull();
    expect(result!.user.id).toBe('user-456');
  });

  it('returns null when the SSO config exists but ssoEnabled is false', async () => {
    // v3: 4 queries. The mock returns the IdP row + a sso_config
    // row with ssoEnabled=false. The lookup returns null.
    const db = buildMockDb([
      [idpRow],
      [{ ...ssoConfig, ssoEnabled: false }],
      [],
      [],
    ]);
    const result = await lookupCfAccessUser(db, testEnv, 'app-aud-123', '[email protected]');
    expect(result).toBeNull();
  });

  it('returns null when the sso_config row does not exist (idp exists but flag is missing)', async () => {
    // v3: the sso_config row could be missing if the IdP was
    // added but the flag was never set. Defensive: the lookup
    // returns null + audits the failure.
    const db = buildMockDb([[idpRow], [], [], []]);
    const result = await lookupCfAccessUser(db, testEnv, 'app-aud-123', '[email protected]');
    expect(result).toBeNull();
  });
});

describe('isCfAccessAuthenticated', () => {
  it('returns true when cfAccessUser is set', () => {
    const c = {
      get: (k: string) => (k === 'cfAccessUser' ? { id: 'u' } as SessionUser : undefined),
    } as any;
    expect(isCfAccessAuthenticated(c)).toBe(true);
  });

  it('returns false when cfAccessUser is not set', () => {
    const c = { get: () => undefined } as any;
    expect(isCfAccessAuthenticated(c)).toBe(false);
  });
});
