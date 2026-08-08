/**
 * Smoke tests for the week 3 + week 4 API surface.
 *
 * We don't have a real D1 in tests, so we mock with an empty D1Database
 * (which causes the better-auth and org middleware to 401 before hitting
 * the route). The structural tests verify the routes are mounted, not
 * their full behavior — full integration tests land when we wire up a
 * proper D1 test harness.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('api surface (week 3 + 4)', () => {
  // ---- Price profiles ----
  it('GET /api/profiles without session returns 401', async () => {
    const res = await app.request('/api/profiles', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/profiles without session returns 401', async () => {
    const res = await app.request(
      '/api/profiles',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Test', wagePerHourCents: 2000, overheadPct: 20, profitPct: 15, productivity: { office: 2500 }, consumablesPerSqftCents: 2 }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/profiles/:id/default without session returns 401', async () => {
    const res = await app.request('/api/profiles/abc/default', { method: 'POST' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  // ---- Customers ----
  it('GET /api/customers without session returns 401', async () => {
    const res = await app.request('/api/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/customers without session returns 401', async () => {
    const res = await app.request(
      '/api/customers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Acme Cleaning' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  // ---- Buildings ----
  it('GET /api/buildings without session returns 401', async () => {
    const res = await app.request('/api/buildings', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/buildings without session returns 401', async () => {
    const res = await app.request(
      '/api/buildings',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Tower', sqft: 50000, segment: 'commercial' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/buildings/:id/areas without session returns 401', async () => {
    const res = await app.request(
      '/api/buildings/abc/areas',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Lobby', sqft: 1500, task: 'lobby' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  // ---- Bids ----
  it('GET /api/bids without session returns 401', async () => {
    const res = await app.request('/api/bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/bids/:id without session returns 401', async () => {
    const res = await app.request('/api/bids/abc', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/bids/calculate without session returns 401', async () => {
    const res = await app.request(
      '/api/bids/calculate',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ areas: [{ name: 'X', sqft: 1000, task: 'office' }] }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/bids without session returns 401', async () => {
    const res = await app.request(
      '/api/bids',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Test bid',
          areas: [{ name: 'Lobby', sqft: 1500, task: 'lobby' }],
        }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('DELETE /api/bids/:id without session returns 401', async () => {
    const res = await app.request('/api/bids/abc', { method: 'DELETE' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  // ---- Edge: unknown route still 404s ----
  it('unknown API route returns 404 (not 401)', async () => {
    const res = await app.request('/api/nonexistent', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(404);
  });

  // ---- Bid templates (week 5) ----
  it('GET /api/bid-templates without session returns 401', async () => {
    const res = await app.request('/api/bid-templates', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('POST /api/bid-templates without session returns 401', async () => {
    const res = await app.request(
      '/api/bid-templates',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Office template',
          lineItems: [{ description: 'Lobby', task: 'lobby', hoursX100: 100, rateCentsPerHour: 2250, totalCents: 8250 }],
        }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  // ---- Bid editing + duplication (week 5) ----
  it('PATCH /api/bids/:id without session returns 401', async () => {
    const res = await app.request(
      '/api/bids/abc',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'New title' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/bids/:id/duplicate without session returns 401', async () => {
    const res = await app.request('/api/bids/abc/duplicate', { method: 'POST' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  // ---- PDF generation (week 6) ----
  it('POST /api/bids/:id/pdf without session returns 401', async () => {
    const res = await app.request('/api/bids/abc/pdf', { method: 'POST' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/bids/:id/pdf without session returns 401', async () => {
    const res = await app.request('/api/bids/abc/pdf', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  // ---- Share tokens (week 6+ polish) ----
  it('POST /api/bids/:id/share without session returns 401', async () => {
    const res = await app.request('/api/bids/abc/share', { method: 'POST' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /api/bids/:id/share without session returns 401', async () => {
    const res = await app.request('/api/bids/abc/share', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });

  it('GET /share/:token (public, no auth) is reachable but rejects bad tokens', async () => {
    const res = await app.request('/share/notatoken', { method: 'GET' }, TEST_ENV);
    // 400 (bad format) or 404 (not found) both acceptable — the point is no 401.
    expect([400, 404]).toContain(res.status);
  });

  // ---- Orgs (multi-org switch, week 6 polish) ----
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
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test' }) },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  it('POST /api/orgs/switch without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/switch',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgId: 'abc' }) },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });
});
