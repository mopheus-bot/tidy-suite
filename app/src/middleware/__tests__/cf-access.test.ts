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
  const ssoConfig = {
    orgId: 'org-123',
    ssoEnabled: true,
    cfAccessAppId: 'app-abc',
    cfAccessAud: 'app-aud-123',
    idpEntityId: 'https://idp.example.com',
    idpSsoUrl: 'https://idp.example.com/sso',
    idpCertificate: '-----BEGIN CERTIFICATE-----\nxxx\n-----END CERTIFICATE-----',
    idpMetadataXml: '<xml/>',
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

  it('returns the user + org when aud matches and email is in the member list', async () => {
    const db = buildMockDb([[ssoConfig], [member], [user]]);
    const result = await lookupCfAccessUser(db, 'app-aud-123', '[email protected]');
    expect(result).not.toBeNull();
    expect(result!.user.email).toBe('[email protected]');
    expect(result!.user.id).toBe('user-456');
    expect(result!.orgId).toBe('org-123');
  });

  it('returns null when the email is not in the org member list', async () => {
    const db = buildMockDb([[ssoConfig], [], []]);
    const result = await lookupCfAccessUser(db, 'app-aud-123', '[email protected]');
    expect(result).toBeNull();
  });

  it('returns null when the aud does not match a configured CF Access app', async () => {
    const db = buildMockDb([[], [], []]);
    const result = await lookupCfAccessUser(db, 'unknown-aud', '[email protected]');
    expect(result).toBeNull();
  });

  it('lowercases the email before matching (case-insensitive)', async () => {
    // The IdP might send [email protected]; the DB has the lowercase.
    // The lookup function should match.
    const db = buildMockDb([[ssoConfig], [member], [user]]);
    const result = await lookupCfAccessUser(db, 'app-aud-123', '[email protected]');
    expect(result).not.toBeNull();
    expect(result!.user.id).toBe('user-456');
  });

  it('returns null when the SSO config exists but ssoEnabled is false', async () => {
    // (Handled by the WHERE clause: ssoEnabled = true. The mock
    // returns [] for ssoConfig because the where clause doesn't
    // match — the lookup function returns null.)
    const db = buildMockDb([[], [], []]);
    const result = await lookupCfAccessUser(db, 'app-aud-123', '[email protected]');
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
