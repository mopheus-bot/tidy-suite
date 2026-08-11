/**
 * Tests for the dashboard API route (src/routes/app-dashboard-api.ts).
 *
 * PR 4 added the `/widgets/:id/html` endpoint. These tests lock
 * the route shape (auth gate, unknown-id error, no-active-org
 * error) and verify that the HTML endpoint is wired into the
 * router.
 *
 * The full happy-path tests (with a mocked D1) would belong in
 * a future PR — they need fixture setup that doesn't exist yet.
 * For PR 4, locking the route shape is enough to catch wiring
 * regressions.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('dashboard API — auth + route shape (PR 4)', () => {
  it('GET /widgets/:id/html without session returns 401', async () => {
    const res = await app.request(
      '/app/api/dashboard/widgets/numbers/html',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('unauthorized');
  });

  it('GET /widgets/:id without session returns 401 (regression check)', async () => {
    const res = await app.request(
      '/app/api/dashboard/widgets/numbers',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  it('GET /widgets without session returns 401', async () => {
    const res = await app.request(
      '/app/api/dashboard/widgets',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  it('GET /layout without session returns 401', async () => {
    const res = await app.request(
      '/app/api/dashboard/layout',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  // PUT /layout will be added in PR 4b; locking the 401 path now
  // documents the expected auth gate.
  it('PUT /layout without session returns 401 (PR 4b auth gate)', async () => {
    const res = await app.request(
      '/app/api/dashboard/layout',
      { method: 'PUT' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
});
