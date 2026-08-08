/**
 * Smoke test for the Hono app.
 * Verifies the basic routes return what they should.
 *
 * Note: GET / is served by Cloudflare Workers Assets (public/index.html)
 * in production. The notFound handler also tries to serve 404.html from
 * Assets for any unmatched non-API path. The test harness doesn't bind
 * ASSETS, so the Worker falls back to a JSON 404 (c.env.ASSETS is undefined).
 * We test the API surface and the notFound contract here.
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

  it('GET / returns a 404 (JSON in test harness, HTML in production via ASSETS)', async () => {
    // In production, GET / is served by Workers Assets from public/index.html.
    // The notFound handler also tries to serve 404.html from Assets for any
    // unmatched non-API path. The test harness has no ASSETS binding, so the
    // Worker falls back to JSON 404. We just verify the status code here.
    const res = await app.request('/', { method: 'GET' }, {
      DB: {} as D1Database,
      ENVIRONMENT: 'test',
    });
    expect(res.status).toBe(404);
  });
});

