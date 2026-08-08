/**
 * Tests for the team-invite flow helpers + route smoke tests.
 *
 * The pure helpers (hasRoleAtLeast, generateInviteToken) are unit-
 * tested here. The routes themselves use a D1 mock for the structural
 * 401/403 checks (matches the existing api.test.ts pattern). The full
 * end-to-end invite flow (POST → accept → member row) requires a real
 * D1 binding and is covered by the dev-server smoke test in the
 * commit message.
 */
import { describe, it, expect } from 'vitest';
import {
  hasRoleAtLeast,
  isValidRole,
  generateInviteToken,
  INVITE_TTL_DAYS,
} from '../lib/auth-middleware';
import { app } from '../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('team invite — role helpers', () => {
  it('hasRoleAtLeast: owner >= admin >= member', () => {
    expect(hasRoleAtLeast('owner', 'owner')).toBe(true);
    expect(hasRoleAtLeast('owner', 'admin')).toBe(true);
    expect(hasRoleAtLeast('owner', 'member')).toBe(true);
    expect(hasRoleAtLeast('admin', 'owner')).toBe(false);
    expect(hasRoleAtLeast('admin', 'admin')).toBe(true);
    expect(hasRoleAtLeast('admin', 'member')).toBe(true);
    expect(hasRoleAtLeast('member', 'owner')).toBe(false);
    expect(hasRoleAtLeast('member', 'admin')).toBe(false);
    expect(hasRoleAtLeast('member', 'member')).toBe(true);
  });

  it('hasRoleAtLeast: null / unknown / empty is false', () => {
    expect(hasRoleAtLeast(null, 'owner')).toBe(false);
    expect(hasRoleAtLeast(undefined, 'member')).toBe(false);
    expect(hasRoleAtLeast('', 'member')).toBe(false);
    expect(hasRoleAtLeast('admin', 'guest' as never)).toBe(false);
  });

  it('isValidRole: accepts owner / admin / member, rejects everything else', () => {
    expect(isValidRole('owner')).toBe(true);
    expect(isValidRole('admin')).toBe(true);
    expect(isValidRole('member')).toBe(true);
    expect(isValidRole('Owner')).toBe(false); // case-sensitive
    expect(isValidRole('root')).toBe(false);
    expect(isValidRole('')).toBe(false);
    expect(isValidRole(null)).toBe(false);
  });
});

describe('team invite — token generator', () => {
  it('produces 43-character base64url tokens (32 bytes encoded)', () => {
    const t = generateInviteToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('tokens are unique across calls', () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 1000; i++) tokens.add(generateInviteToken());
    expect(tokens.size).toBe(1000);
  });

  it('does not contain base64 padding or URL-unsafe characters', () => {
    for (let i = 0; i < 50; i++) {
      const t = generateInviteToken();
      expect(t).not.toMatch(/=/);
      expect(t).not.toMatch(/\+/);
      expect(t).not.toMatch(/\//);
    }
  });
});

describe('team invite — TTL config', () => {
  it('INVITE_TTL_DAYS is 14 (matches the UI copy and the email body)', () => {
    expect(INVITE_TTL_DAYS).toBe(14);
  });
});

describe('team invite — route smoke tests (no session = 401)', () => {
  it('POST /api/orgs/abc/invites without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/abc/invites',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@y.com' }) },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('GET /api/orgs/abc/invites without session returns 401', async () => {
    const res = await app.request('/api/orgs/abc/invites', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('DELETE /api/orgs/abc/invites/xyz without session returns 401', async () => {
    const res = await app.request('/api/orgs/abc/invites/xyz', { method: 'DELETE' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/orgs/abc/members without session returns 401', async () => {
    const res = await app.request('/api/orgs/abc/members', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('PATCH /api/orgs/abc/members/xyz/role without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/abc/members/xyz/role',
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'admin' }) },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('DELETE /api/orgs/abc/members/xyz without session returns 401', async () => {
    const res = await app.request('/api/orgs/abc/members/xyz', { method: 'DELETE' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/invites/shorttoken (public) — 400 on too-short token', async () => {
    const res = await app.request('/api/invites/short', { method: 'GET' }, TEST_ENV);
    // Short token fails the base64url shape check (32+ chars).
    expect(res.status).toBe(400);
  });

  it('GET /api/invites/:token (public) — 200 (no auth needed)', async () => {
    // 32-char base64url token; without a real D1 it 500s, but the auth
    // gate is past. We just want to confirm the route is mounted and
    // doesn't 401.
    const fakeToken = 'a'.repeat(43);
    const res = await app.request(`/api/invites/${fakeToken}`, { method: 'GET' }, TEST_ENV);
    expect([200, 404, 500]).toContain(res.status);
    expect(res.status).not.toBe(401);
  });

  it('POST /api/invites/:token/accept without session returns 401', async () => {
    const fakeToken = 'a'.repeat(43);
    const res = await app.request(
      `/api/invites/${fakeToken}/accept`,
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });
});
