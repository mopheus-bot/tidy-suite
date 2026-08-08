/**
 * Smoke tests for auth + org routes.
 * v0.1: we don't have a real D1 in tests, so we mock with a partial interface.
 * The structural tests verify the route shape, not the full flow.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('auth + orgs routes', () => {
  it('GET /api/me without session returns 401', async () => {
    const res = await app.request('/api/me', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('unauthorized');
  });

  it('GET /api/orgs without session returns 401', async () => {
    const res = await app.request('/api/orgs', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/orgs/active without session returns 401', async () => {
    const res = await app.request('/api/orgs/active', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/orgs without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Test Org' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('better-auth catch-all is mounted at /api/auth/*', async () => {
    // The better-auth handler should respond to a sign-in attempt (even with
    // a mock D1, it shouldn't 404 — it'll error on the DB but route exists).
    const res = await app.request(
      '/api/auth/sign-in/email',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'x@example.com', password: 'password123' }),
      },
      TEST_ENV
    );
    // Should NOT be 404 — that means the catch-all is mounted.
    expect(res.status).not.toBe(404);
  });
});
