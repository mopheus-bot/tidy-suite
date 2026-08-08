/**
 * Smoke test for the Hono app.
 * Verifies the basic routes return what they should.
 *
 * Note: GET / is served by Cloudflare Workers Assets (public/index.html)
 * in production, not by a Worker route. The test harness doesn't bind
 * the assets, so / returns 404 here. We test the API surface instead.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../index';

describe('app', () => {
  it('GET /api/ping returns pong', async () => {
    const res = await app.request('/api/ping', { method: 'GET' }, {
      DB: {} as D1Database,
      ENVIRONMENT: 'test',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { pong: boolean; ts: number };
    expect(json.pong).toBe(true);
    expect(typeof json.ts).toBe('number');
  });

  it('GET /api/health returns a status payload (with mocked DB failure)', async () => {
    const res = await app.request('/api/health', { method: 'GET' }, {
      DB: {} as D1Database, // Will throw on prepare()
      ENVIRONMENT: 'test',
    });
    // With an empty mock D1, the health check should still return a structured response.
    expect([200, 503]).toContain(res.status);
    const json = (await res.json()) as { service: string; environment: string };
    expect(json.service).toBe('tidy');
    expect(json.environment).toBe('test');
  });

  it('GET / returns 404 in the test harness (assets binding not present)', async () => {
    // In production, GET / is served by Workers Assets from public/.
    // The test harness doesn't bind those, so the Worker 404s.
    // This is a structural check that the marketing site is NOT a Worker route.
    const res = await app.request('/', { method: 'GET' }, {
      DB: {} as D1Database,
      ENVIRONMENT: 'test',
    });
    expect(res.status).toBe(404);
  });
});
