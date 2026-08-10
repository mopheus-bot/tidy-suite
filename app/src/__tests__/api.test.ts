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

  // ---- CSV bulk-import (week 9 polish, v0.8 auto-create) ----
  it('POST /api/import/bids-csv without session returns 401', async () => {
    const res = await app.request(
      '/api/import/bids-csv',
      {
        method: 'POST',
        headers: { 'content-type': 'text/csv' },
        body: 'bid_title,customer_name,profile_name,line_item_description,line_item_task,line_item_sqft,line_item_hours,line_item_rate_per_hour_cents\n"Test bid","Test customer","Test profile","desc","vacuum",100,1.0,2000',
      },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  // ---- Seed sample data (v0.8 onboarding) ----
  it('POST /api/seed/sample-data without session returns 401', async () => {
    const res = await app.request(
      '/api/seed/sample-data',
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      TEST_ENV
    );
    expect(res.status).toBe(401);
  });

  // ---- Public intake (week 8) ----
  it('POST /api/intake/prospect without env config returns 503', async () => {
    // Without INTAKE_TOKEN/INTAKE_ORG_ID set, the route returns 503
    // (not configured). The token check happens *after* the env check.
    const res = await app.request(
      '/api/intake/prospect',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Test' }),
      },
      TEST_ENV
    );
    expect(res.status).toBe(503);
  });

  it('POST /api/intake/prospect with wrong intake token returns 401', async () => {
    const envWithIntake = {
      ...TEST_ENV,
      INTAKE_TOKEN: 'correct-token',
      INTAKE_ORG_ID: 'some-org-id',
    };
    const res = await app.request(
      '/api/intake/prospect',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-intake-token': 'wrong-token',
        },
        body: JSON.stringify({ name: 'Test' }),
      },
      envWithIntake
    );
    expect(res.status).toBe(401);
  });

  // ---- Lost-bids re-engage (week 11 / QA #4) ----
  it('POST /api/lost-bids/:id/reengage without session returns 401', async () => {
    const res = await app.request(
      '/api/lost-bids/any-bid-id/reengage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  // ---- Per-org email FROM (v2 of email architecture, 2026-08-10) ----
  it('PATCH /api/orgs/:id without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ emailFrom: 'Moes Cleaning Co <hello@moes.co>' }),
      },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  // ---- Per-org Resend domain (Path 1 of §10a, 2026-08-10) ----
  it('GET /api/orgs/:id/domain without session returns 401', async () => {
    const res = await app.request('/api/orgs/any-org-id/domain', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(401);
  });
  it('POST /api/orgs/:id/domain without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/domain',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'moescleaning.com' }),
      },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
  it('DELETE /api/orgs/:id/domain without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/domain',
      { method: 'DELETE' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
  it('POST /api/orgs/:id/test-email without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/test-email',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  // ---- Path 2 (Tidy-owned subdomain, 2026-08-10) ----
  it('GET /api/orgs/:id/mail-slug/check without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/mail-slug/check?slug=moescleaning',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });

  // ---- Path 3 (per-tenant Cloudflare, 2026-08-10) ----
  it('GET /api/orgs/:id/connect-cloudflare without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/connect-cloudflare',
      { method: 'GET' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
  it('POST /api/orgs/:id/connect-cloudflare without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/connect-cloudflare',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiToken: 'x', domain: 'y.com' }) },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
  it('DELETE /api/orgs/:id/connect-cloudflare without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/connect-cloudflare',
      { method: 'DELETE' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
  it('POST /api/orgs/:id/connect-cloudflare/resync without session returns 401', async () => {
    const res = await app.request(
      '/api/orgs/any-org-id/connect-cloudflare/resync',
      { method: 'POST' },
      TEST_ENV,
    );
    expect(res.status).toBe(401);
  });
});
