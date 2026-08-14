/**
 * NAV-RESTRUCTURE PR 2 (2026-08-11) + PR 5 (2026-08-12) + IA-V3 PR 0 (2026-08-14): the URL moves.
 *
 * V2 (PR 2 + PR 4 + PR 5): the new canonical URLs were /app/pipeline/* (PR 2),
 * /app/team/* (PR 4), and /app/outbound/* (PR 5). The legacy URLs
 * (/app/customers, /app/bids, /app/invoices, /app/money) 301'd to the V2
 * canonical.
 *
 * V3 (IA-V3 PR 0, 2026-08-14): the V2→V3 redirect map per
 * docs/IA-V3.md §7.2. The legacy URLs now 301 DIRECTLY to the V3
 * canonical (single hop — no chain through V2 paths). V3 paths:
 *   - /app/customers       → /app/customers/list
 *   - /app/customers/:id   → /app/customers/list?customer=:id (popup)
 *   - /app/prospects       → /app/prospects/list
 *   - /app/prospects/:id   → /app/prospects/list?prospect=:id (popup)
 *   - /app/bids            → /app/prospects/bids
 *   - /app/bids/new        → /app/prospects/bids?new=1 (popup)
 *   - /app/bids/:id        → /app/prospects/bids?bid=:id (popup)
 *   - /app/profiles        → /app/prospects/profiles
 *   - /app/lost-bids       → /app/prospects/lost
 *   - /app/invoices        → /app/customers/invoices
 *   - /app/invoices/:id    → /app/customers/invoices?invoice=:id (popup)
 *   - /app/money           → /app/customers/invoices
 *   - /app/money/invoices  → /app/customers/invoices
 *   - /app/money/invoices/:id → /app/customers/invoices?invoice=:id (popup)
 *   - /app/buildings       → /app/customers/list
 *   - /app/buildings/:id   → /app/customers/list?building=:id (popup)
 *   - /app/schedule        → /app/customers/schedule (V3 default: customer context)
 *   - /app/schedule/new    → /app/customers/schedule?new=1 (popup)
 *   - /app/schedule/:id    → /app/customers/schedule?entry=:id (popup)
 *   - /app/timesheet       → /app/team/timesheet (UNCHANGED target from V2)
 *   - /app/timesheet.csv   → /app/team/timesheet.csv (UNCHANGED)
 *
 * The V2 paths (/app/pipeline/*, /app/outbound/*, /app/team/schedule,
 * /app/team, etc.) keep working in PR-0 — their V2→V3 redirects ship
 * in the same PR that kills each V2 route (PR-A through PR-G per
 * IA-V3.md §9.5). The "is the new canonical (NOT a 301)" tests below
 * still pass because the V2 routes are still live.
 *
 * The redirect is 301 (permanent) so the browser caches it for
 * future visits. These tests hit the actual Hono app via app.request()
 * and verify the redirect map. No session is needed because the
 * redirect is a leaf route — it fires before any auth check on the
 * underlying route handler.
 */
import { describe, it, expect } from 'vitest';
import { app } from '../index';

const TEST_ENV = {
  DB: {} as D1Database,
  AUTH_SECRET: 'test-secret',
  BETTER_AUTH_URL: 'http://localhost:8787',
  ENVIRONMENT: 'test' as const,
};

describe('IA-V3 PR 0 (2026-08-14) — V0 → V3 URL redirects (single hop)', () => {
  // /app/customers → /app/customers/list
  it('GET /app/customers redirects 301 to /app/customers/list', async () => {
    const res = await app.request('/app/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  // /app/customers/:id → /app/customers/list?customer=:id (V3 popup pattern)
  it('GET /app/customers/:id redirects 301 to /app/customers/list?customer=:id', async () => {
    const res = await app.request('/app/customers/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  // /app/prospects → /app/prospects/list
  it('GET /app/prospects redirects 301 to /app/prospects/list', async () => {
    const res = await app.request('/app/prospects', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list');
  });

  // /app/prospects/:id → /app/prospects/list?prospect=:id (V3 popup pattern)
  it('GET /app/prospects/:id redirects 301 to /app/prospects/list?prospect=:id', async () => {
    const res = await app.request('/app/prospects/b2c3d4e5f67890a1b2c3d4e5f67890a1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list?prospect=b2c3d4e5f67890a1b2c3d4e5f67890a1');
  });

  // /app/bids → /app/prospects/bids
  it('GET /app/bids redirects 301 to /app/prospects/bids', async () => {
    const res = await app.request('/app/bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids');
  });

  // /app/bids/new → /app/prospects/bids?new=1 (V3 popup pattern — V2
  // used a separate /app/pipeline/bids/new route, V3 collapses to the
  // list with ?new=1)
  it('GET /app/bids/new redirects 301 to /app/prospects/bids?new=1', async () => {
    const res = await app.request('/app/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?new=1');
  });

  // /app/bids/:id → /app/prospects/bids?bid=:id (V3 popup pattern)
  it('GET /app/bids/:id redirects 301 to /app/prospects/bids?bid=:id', async () => {
    const res = await app.request('/app/bids/c3d4e5f67890a1b2c3d4e5f67890a1b2', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?bid=c3d4e5f67890a1b2c3d4e5f67890a1b2');
  });

  // /app/profiles → /app/prospects/profiles
  it('GET /app/profiles redirects 301 to /app/prospects/profiles', async () => {
    const res = await app.request('/app/profiles', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/profiles');
  });

  // /app/lost-bids → /app/prospects/lost
  it('GET /app/lost-bids redirects 301 to /app/prospects/lost', async () => {
    const res = await app.request('/app/lost-bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/lost');
  });

  // /app/invoices → /app/customers/invoices (V3 — V2 sent to /app/outbound/invoices)
  it('GET /app/invoices redirects 301 to /app/customers/invoices', async () => {
    const res = await app.request('/app/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  // /app/invoices/:id → /app/customers/invoices?invoice=:id (V3 popup pattern)
  it('GET /app/invoices/:id redirects 301 to /app/customers/invoices?invoice=:id', async () => {
    const res = await app.request('/app/invoices/inv_321', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices?invoice=inv_321');
  });

  // /app/money → /app/customers/invoices (V3 — the V2 /app/money tab is
  // gone in V3; everything money-related is under Customers)
  it('GET /app/money redirects 301 to /app/customers/invoices', async () => {
    const res = await app.request('/app/money', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  it('GET /app/money/invoices redirects 301 to /app/customers/invoices', async () => {
    const res = await app.request('/app/money/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  it('GET /app/money/invoices/:id redirects 301 to /app/customers/invoices?invoice=:id', async () => {
    const res = await app.request('/app/money/invoices/inv_321', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices?invoice=inv_321');
  });

  // /app/buildings → /app/customers/list (V3 — V2 sent to /app/pipeline/customers)
  it('GET /app/buildings redirects 301 to /app/customers/list', async () => {
    const res = await app.request('/app/buildings', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  // /app/buildings/:id → /app/customers/list?building=:id (V3 popup pattern —
  // same shape as V2, just with the V3 customers list as the target)
  it('GET /app/buildings/:id redirects 301 to /app/customers/list?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_654', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?building=bld_654');
  });

  // The V2 canonical URLs themselves are NOT redirects — they're
  // the actual route handlers. They may render (200), require auth
  // (401), or whatever the underlying handler does. They should
  // NOT be 301 redirects. The V2 paths keep working in PR-0; the
  // V2→V3 redirects ship in the same PR that kills each V2 route
  // (PR-A through PR-G per IA-V3.md §9.5).
  it('GET /app/pipeline/customers is the V2 canonical (NOT a 301 — V2→V3 redirect ships in PR-A)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/outbound is the V2 canonical (NOT a 301 — V2→V3 redirect ships in PR-D)', async () => {
    const res = await app.request('/app/outbound', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/outbound/invoices is the V2 canonical (NOT a 301 — V2→V3 redirect ships in PR-D)', async () => {
    const res = await app.request('/app/outbound/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/pipeline is the V2 canonical (NOT a 301 — V2→V3 redirect ships in PR-B)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/team is the V2 canonical (NOT a 301 — V2→V3 redirect ships in PR-B)', async () => {
    const res = await app.request('/app/team', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // Query string preservation (PR 2 polish, 2026-08-11; verified
  // again in IA-V3 PR 0 against V3 targets).
  // When a legacy URL is hit with a filter / sort / status query
  // param, the redirect must preserve it so the user lands on the
  // new URL with the same view they had. The popup-pattern
  // redirects (/app/customers/:id, /app/bids/:id, /app/invoices/:id,
  // /app/buildings/:id) explicitly REPLACE the query string with
  // the popup param and drop any other params — the popup-id
  // target IS the relevant state.
  it('GET /app/bids?status=draft&sort=created-desc preserves the query string on redirect', async () => {
    const res = await app.request('/app/bids?status=draft&sort=created-desc', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?status=draft&sort=created-desc');
  });

  // /app/bids?new=1 is the explicit popup-pattern exception — the
  // source's query string is REPLACED with ?new=1 (the V3 bids list
  // reads ?new=1 and opens the new-bid popup on load). This is
  // intentionally redundant: the V0 /app/bids/new URL (no query
  // string) and the V0 /app/bids?new=1 URL both land on
  // /app/prospects/bids?new=1.
  it('GET /app/bids?new=1 REPLACES with /app/prospects/bids?new=1 (popup on load)', async () => {
    const res = await app.request('/app/bids?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?new=1');
  });

  it('GET /app/customers?new=1 preserves the query string on redirect (semantically equivalent to /app/customers)', async () => {
    const res = await app.request('/app/customers?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?new=1');
  });

  it('GET /app/prospects?status=new preserves the query string on redirect', async () => {
    const res = await app.request('/app/prospects?status=new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list?status=new');
  });

  it('GET /app/lost-bids?someFilter=x preserves the query string on redirect', async () => {
    const res = await app.request('/app/lost-bids?someFilter=x', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/lost?someFilter=x');
  });

  // /app/buildings/:id is the explicit exception — the source URL's
  // query string is REPLACED with ?building=:id (the popup-pattern
  // path). Other query params on the source URL are dropped.
  it('GET /app/buildings/:id REPLACES the query string with ?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_999?someOtherParam=ignored', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?building=bld_999');
  });

  it('GET /app/buildings/:id (no source query string) just appends ?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_999', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?building=bld_999');
  });

  // ----- IA-V3 PR 0: M3 mounts → V3 paths -----
  // V2 sent /app/schedule → /app/team/schedule. V3 splits the
  // schedule into Customers > Schedule (when) + Team > Dispatch
  // (who). V0 /app/schedule has no context cue, so default to
  // customer context (per IA-V3.md §7.2.1). The V2 /app/team/schedule
  // smart-redirect logic (based on ?customer_id / ?crew_id) ships
  // in PR-C with the schedule split.
  it('GET /app/schedule redirects 301 to /app/customers/schedule (V3 default: customer context)', async () => {
    const res = await app.request('/app/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule');
  });

  it('GET /app/schedule/new redirects 301 to /app/customers/schedule?new=1', async () => {
    const res = await app.request('/app/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?new=1');
  });

  it('GET /app/schedule/:id redirects 301 to /app/customers/schedule?entry=:id', async () => {
    const res = await app.request('/app/schedule/sch_42', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?entry=sch_42');
  });

  it('GET /app/timesheet redirects 301 to /app/team/timesheet (UNCHANGED target from V2)', async () => {
    const res = await app.request('/app/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet');
  });

  it('GET /app/timesheet.csv redirects 301 to /app/team/timesheet.csv (preserves ?from / ?to)', async () => {
    const res = await app.request('/app/timesheet.csv?from=100&to=200', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet.csv?from=100&to=200');
  });

  it('GET /app/team/schedule is the V2 canonical (NOT a 301 — V2→V3 smart-redirect ships in PR-C)', async () => {
    const res = await app.request('/app/team/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/team/timesheet is the V2 canonical (NOT a 301 — UNCHANGED in V3)', async () => {
    const res = await app.request('/app/team/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/crew is unchanged (crew surface, different auth, NOT a 301)', async () => {
    const res = await app.request('/app/crew', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // ----- IA-V3 PR 0 hotfix (2026-08-14): V0 :id patterns constrained to
  // 32-char hex. The unconstrained `:id` would match the V3 sub-paths
  // (`/app/prospects/bids`, `/app/customers/list`, etc.) and 301 them to
  // the wrong URL. These tests verify the V3 paths are NOT matched by
  // the V0 redirect — they should 404 (the V3 routes don't exist yet
  // and ship in PR-A through PR-G per IA-V3.md §9.5.1). The
  // Location header is /app/customers/list?customer=list or
  // /app/prospects/list?prospect=bids if the bug were present.

  it('GET /app/prospects/bids (V3 path) is NOT matched by V0 /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/bids', { method: 'GET' }, TEST_ENV);
    // Status should be 404 (V3 route not registered yet) — NOT 301
    // with Location pointing at /app/prospects/list?prospect=bids.
    expect(res.status).toBe(404);
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=bids');
  });

  it('GET /app/prospects/pipeline (V3 path) is NOT matched by V0 /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(404);
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=pipeline');
  });

  it('GET /app/customers/list (V3 path) is NOT matched by V0 /app/customers/:id redirect', async () => {
    const res = await app.request('/app/customers/list', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(404);
    expect(res.headers.get('Location')).not.toBe('/app/customers/list?customer=list');
  });

  it('GET /app/customers/invoices (V3 path) is NOT matched by V0 /app/customers/:id redirect', async () => {
    const res = await app.request('/app/customers/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(404);
    expect(res.headers.get('Location')).not.toBe('/app/customers/list?customer=invoices');
  });

  // 32-char hex IDs DO match the V0 redirect (regression coverage
  // for the constraint — make sure the constraint doesn't over-match).
  it('GET /app/prospects/{32-char-hex} (V0 real ID) still 301s to /app/prospects/list?prospect=...', async () => {
    const res = await app.request('/app/prospects/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list?prospect=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/customers/{32-char-hex} (V0 real ID) still 301s to /app/customers/list?customer=...', async () => {
    const res = await app.request('/app/customers/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });
});
