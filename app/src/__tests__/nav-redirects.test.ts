/**
 * NAV-RESTRUCTURE PR 2 (2026-08-11) + PR 5 (2026-08-12): the URL
 * moves. The new canonical URLs are /app/pipeline/* (PR 2),
 * /app/team/* (PR 4), and /app/outbound/* (PR 5). The legacy URLs
 * (/app/customers, /app/bids, /app/invoices, /app/money) 301 to
 * the new canonical. The redirect is 301 (permanent) so the
 * browser caches it for future visits.
 *
 * These tests hit the actual Hono app via app.request() and verify
 * the redirect map. No session is needed because the redirect is a
 * leaf route — it fires before any auth check on the underlying
 * route handler.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('NAV-RESTRUCTURE PR 2 — URL redirects (2026-08-11)', () => {
  // /app/customers → /app/pipeline/customers
  it('GET /app/customers redirects 301 to /app/pipeline/customers', async () => {
    const res = await app.request('/app/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers');
  });

  it('GET /app/customers/:id redirects 301 to /app/pipeline/customers/:id', async () => {
    const res = await app.request('/app/customers/cust_123', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers/cust_123');
  });

  // /app/prospects → /app/pipeline/prospects
  it('GET /app/prospects redirects 301 to /app/pipeline/prospects', async () => {
    const res = await app.request('/app/prospects', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/prospects');
  });

  it('GET /app/prospects/:id redirects 301 to /app/pipeline/prospects/:id', async () => {
    const res = await app.request('/app/prospects/pros_456', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/prospects/pros_456');
  });

  // /app/bids → /app/pipeline/bids (with sub-routes)
  it('GET /app/bids redirects 301 to /app/pipeline/bids', async () => {
    const res = await app.request('/app/bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/bids');
  });

  it('GET /app/bids/new redirects 301 to /app/pipeline/bids/new', async () => {
    const res = await app.request('/app/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/bids/new');
  });

  it('GET /app/bids/:id redirects 301 to /app/pipeline/bids/:id', async () => {
    const res = await app.request('/app/bids/bid_789', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/bids/bid_789');
  });

  // /app/profiles → /app/pipeline/profiles
  it('GET /app/profiles redirects 301 to /app/pipeline/profiles', async () => {
    const res = await app.request('/app/profiles', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/profiles');
  });

  // /app/lost-bids → /app/pipeline/lost
  it('GET /app/lost-bids redirects 301 to /app/pipeline/lost', async () => {
    const res = await app.request('/app/lost-bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/lost');
  });

  // /app/invoices → /app/outbound/invoices (PR 2 + PR 5: the
  // /app/money canonical was further moved to /app/outbound/invoices
  // when the Outbound section was created in PR 5)
  it('GET /app/invoices redirects 301 to /app/outbound/invoices', async () => {
    const res = await app.request('/app/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/outbound/invoices');
  });

  it('GET /app/invoices/:id redirects 301 to /app/outbound/invoices/:id', async () => {
    const res = await app.request('/app/invoices/inv_321', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/outbound/invoices/inv_321');
  });

  // /app/money → /app/outbound/invoices (PR 2 → PR 5 rename: when
  // the Outbound section was created, the invoice list moved from
  // /app/money to /app/outbound/invoices)
  it('GET /app/money redirects 301 to /app/outbound/invoices', async () => {
    const res = await app.request('/app/money', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/outbound/invoices');
  });

  it('GET /app/money/invoices redirects 301 to /app/outbound/invoices', async () => {
    const res = await app.request('/app/money/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/outbound/invoices');
  });

  it('GET /app/money/invoices/:id redirects 301 to /app/outbound/invoices/:id', async () => {
    const res = await app.request('/app/money/invoices/inv_321', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/outbound/invoices/inv_321');
  });

  // /app/buildings → /app/pipeline/customers (buildings are a sub-resource)
  it('GET /app/buildings redirects 301 to /app/pipeline/customers', async () => {
    const res = await app.request('/app/buildings', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers');
  });

  it('GET /app/buildings/:id redirects 301 to /app/pipeline/customers?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_654', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers?building=bld_654');
  });

  // The new canonical URLs themselves are NOT redirects — they're
  // the actual route handlers. They may render (200), require auth
  // (401), or whatever the underlying handler does. They should
  // NOT be 301 redirects.
  it('GET /app/pipeline/customers is the new canonical (NOT a 301)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/outbound is the new canonical (NOT a 301)', async () => {
    const res = await app.request('/app/outbound', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/outbound/invoices is the new canonical (NOT a 301)', async () => {
    const res = await app.request('/app/outbound/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/pipeline is unchanged (NOT a 301)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/team is unchanged (NOT a 301)', async () => {
    const res = await app.request('/app/team', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // Query string preservation (PR 2 polish, 2026-08-11).
  // When a legacy URL is hit with a filter / sort / status query
  // param, the redirect must preserve it so the user lands on the
  // new URL with the same view they had. The /app/buildings/:id
  // redirect is the explicit exception — it REPLACES the query
  // string with ?building=:id (the popup-pattern path for PR 3).
  it('GET /app/bids?status=draft&sort=created-desc preserves the query string on redirect', async () => {
    const res = await app.request('/app/bids?status=draft&sort=created-desc', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/bids?status=draft&sort=created-desc');
  });

  it('GET /app/customers?new=1 preserves the query string on redirect', async () => {
    const res = await app.request('/app/customers?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers?new=1');
  });

  it('GET /app/prospects?status=new preserves the query string on redirect', async () => {
    const res = await app.request('/app/prospects?status=new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/prospects?status=new');
  });

  it('GET /app/lost-bids preserves the query string on redirect', async () => {
    const res = await app.request('/app/lost-bids?someFilter=x', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/lost?someFilter=x');
  });

  // /app/buildings/:id is the explicit exception — the source URL's
  // query string is REPLACED with ?building=:id (the popup-pattern
  // path for PR 3). Other query params on the source URL are dropped.
  it('GET /app/buildings/:id REPLACES the query string with ?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_999?someOtherParam=ignored', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers?building=bld_999');
  });

  it('GET /app/buildings/:id (no source query string) just appends ?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_999', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/pipeline/customers?building=bld_999');
  });

  // ----- NAV-RESTRUCTURE PR 4 (2026-08-11): M3 mounts moved to /app/team/* -----
  // M3 (scheduling + timekeeping) was originally going to live at
  // /app/schedule and /app/timesheet. Per NAV-RESTRUCTURE PR 4, the
  // office-side M3 surfaces moved under /app/team/* (the people
  // surface). The crew surface (magic-link auth, /app/crew/*) stays
  // at /app/crew — different user, different auth.

  it('GET /app/schedule redirects 301 to /app/team/schedule', async () => {
    const res = await app.request('/app/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/schedule');
  });

  it('GET /app/schedule/new redirects 301 to /app/team/schedule/new', async () => {
    const res = await app.request('/app/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/schedule/new');
  });

  it('GET /app/schedule/:id redirects 301 to /app/team/schedule/:id', async () => {
    const res = await app.request('/app/schedule/sch_42', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/schedule/sch_42');
  });

  it('GET /app/timesheet redirects 301 to /app/team/timesheet', async () => {
    const res = await app.request('/app/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet');
  });

  it('GET /app/timesheet.csv redirects 301 to /app/team/timesheet.csv (preserves ?from / ?to)', async () => {
    const res = await app.request('/app/timesheet.csv?from=100&to=200', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet.csv?from=100&to=200');
  });

  it('GET /app/team/schedule is the new canonical (NOT a 301)', async () => {
    const res = await app.request('/app/team/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/team/timesheet is the new canonical (NOT a 301)', async () => {
    const res = await app.request('/app/team/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/crew is unchanged (crew surface, different auth, NOT a 301)', async () => {
    const res = await app.request('/app/crew', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });
});
