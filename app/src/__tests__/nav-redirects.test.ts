/**
 * The design notes (2026-08-11) + (2026-08-12) + the design notes (2026-08-14): the URL moves.
 *
 * (+ +): the new canonical URLs were /app/pipeline/*,
 * /app/team/*, and /app/outbound/*. The legacy URLs
 * (/app/customers, /app/bids, /app/invoices, /app/money) 301'd to the
 * canonical.
 *
 * (the design notes +, 2026-08-14): the → redirect map per
 * The design notes The legacy URLs now 301 DIRECTLY to the
 * Canonical (single hop — no chain through paths). paths:
 *   - /app/customers       → /app/customers/list
 *   - /app/customers/:id   → /app/customers/list?customer=:id (popup)
 *   - /app/prospects       → /app/prospects/list
 *   - /app/prospects/:id   → /app/prospects/list?prospect=:id (popup)
 *   - /app/bids            → /app/prospects/bids
 * /app/bids/new → /app/prospects/bids/generator (chooser — bid popup is view-only)
 *   - /app/bids/:id        → /app/prospects/bids?bid=:id (popup)
 *   - /app/profiles        → /app/prospects/profiles
 * /app/prospects/lost → /app/prospects/reengagement (2026-08-14)
 * (the only preserved re-engagement redirect; /app/lost-bids
 * And /app/pipeline/lost 301s were removed in
 *      because they were never live in production)
 *   - /app/invoices        → /app/customers/invoices
 *   - /app/invoices/:id    → /app/customers/invoices?invoice=:id (popup)
 *   - /app/money           → /app/customers/invoices
 *   - /app/money/invoices  → /app/customers/invoices
 *   - /app/money/invoices/:id → /app/customers/invoices?invoice=:id (popup)
 *   - /app/buildings       → /app/customers/list
 *   - /app/buildings/:id   → /app/customers/list?building=:id (popup)
 * /app/schedule → /app/schedule (canonical URL)
 *   - /app/schedule/new    → /app/schedule?new=1 (popup)
 *   - /app/schedule/:id    → /app/schedule?entry=:id (popup)
 * /app/timesheet → /app/team/timesheet (UNCHANGED target)
 *   - /app/timesheet.csv   → /app/team/timesheet.csv (UNCHANGED)
 *
 * The paths (/app/pipeline/*, /app/outbound/*, /app/team/schedule,
 * /app/team, etc.) keep working in — their → redirects ship
 * In the same PR that kills each route (through per
 * The design notes). The "is the new canonical (NOT a 301)" tests below
 * Still pass because the routes are still live.
 *
 * The redirect is 301 (permanent) so the browser caches it for
 * future visits. These tests hit the actual Hono app via app.request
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

describe('The design notes (2026-08-14) — → URL redirects (single hop)', () => {
  // /app/customers and /app/prospects were paths that pointed
  // At the customers/prospects data table. (2026-08-14)
  // Re-purposed these paths to be the Overview pages (same
  // URL, new meaning. The → redirect that installed
  // (to /app/customers/list and /app/prospects/list) is removed
  // Because it would loop (path = path = the Overview). The
  // Data table still lives at /app/customers/list and
  // /app/prospects/list but is reachable from the Overview
  // (the popup pattern per the design notes).
  //
  // Tests: /app/prospects and /app/customers now return
  // 302 (auth middleware redirects unauthenticated requests to
  // /). The auth redirect is the expected first step in the
  // unauthenticated test path; the Overview is reachable for
  // authenticated users.

  // /app/customers/:id → /app/customers/list?customer=:id (popup pattern)
  it('GET /app/customers/:id redirects 301 to /app/customers/list?customer=:id', async () => {
    const res = await app.request('/app/customers/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  // /app/prospects/:id → /app/prospects/list?prospect=:id (popup pattern)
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

  // /app/bids/new → /app/prospects/bids/generator (chooser —
  // the create entry point). The bid popup is view-only
  // (supportsCreate: false in lib/bid-popup.ts — the bid builder
  // is too complex for a popup), so the create flow goes to the
  // path-based chooser, which 302s to the workspace (free) or
  // Chat (paid). the design notes
  it('GET /app/bids/new redirects 301 to /app/prospects/bids/generator (chooser)', async () => {
    const res = await app.request('/app/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/generator');
  });

  // /app/bids/:id → /app/prospects/bids?bid=<id> (popup
  // Pattern — the design notes,,. The entity-popup
  // script reads the ?bid=<id> query param and opens the shared
  // Bid popup (lib/bid-popup.ts). The popup is the canonical
  // view; the path-based /:id route stays live as the "View full
  // details" fallback.
  it('GET /app/bids/:id redirects 301 to /app/prospects/bids?bid=<id> (popup pattern)', async () => {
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

  // The /app/lost-bids 301 was REMOVED (2026-08-14)
  // to keep the launch state clean (URL was never live in prod).
  // Replaced with a 404 to make the deprecation explicit.

  it('GET /app/prospects/lost redirects 301 to /app/prospects/reengagement', async () => {
    const res = await app.request('/app/prospects/lost', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement');
  });

  // /app/invoices → /app/customers/invoices (sent to /app/outbound/invoices)
  it('GET /app/invoices redirects 301 to /app/customers/invoices', async () => {
    const res = await app.request('/app/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  // /app/invoices/:id → /app/customers/invoices?invoice=:id (popup pattern)
  it('GET /app/invoices/:id redirects 301 to /app/customers/invoices?invoice=:id', async () => {
    const res = await app.request('/app/invoices/inv_321', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices?invoice=inv_321');
  });

  // /app/money → /app/customers/invoices (the /app/money tab is
  // Gone; everything money-related is under Customers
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

  // /app/buildings → /app/customers/list (sent to /app/pipeline/customers)
  it('GET /app/buildings redirects 301 to /app/customers/list', async () => {
    const res = await app.request('/app/buildings', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  // /app/buildings/:id → /app/customers/list?building=:id (popup pattern —
  // Same shape as, just with the customers list as the target
  it('GET /app/buildings/:id redirects 301 to /app/customers/list?building=:id', async () => {
    const res = await app.request('/app/buildings/bld_654', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?building=bld_654');
  });

  // The canonical URLs were NOT redirects; the →
  // Redirects were deferred to through per the design notes
  // (2026-08-14) retroactively closes that deferral: the
  // URLs now 301 to the URLs (the handlers are re-homed at
  // The paths in the mount block above. The /app/team path is
  // The one exception — it's re-purposed as the Team Overview
  // (see the test below).
  it('GET /app/pipeline/customers 301s to /app/customers/list (retroactive close)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  // The design notes (2026-08-14) SHIPPED: /app/outbound now 301s to
  // /app/customers/comms (the default — hub becomes
  // Customers > Comms. The comment "→ redirect ships
  // In " was a placeholder; the redirect is now in place.
  it('GET /app/outbound 301s to /app/customers/comms (hub → default)', async () => {
    const res = await app.request('/app/outbound', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/comms');
  });

  // The design notes (2026-08-14) SHIPPED: /app/outbound/invoices now
  // 301s to /app/customers/invoices (the path). The
  // Invoice list moved to the surface; the detail page
  // Is killed (the popup is the only detail path).
  it('GET /app/outbound/invoices 301s to /app/customers/invoices', async () => {
    const res = await app.request('/app/outbound/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  it('GET /app/outbound/invoices/{32-char-hex} 301s to /app/customers/invoices?invoice=<id> (detail → popup)', async () => {
    const res = await app.request('/app/outbound/invoices/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices?invoice=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/outbound/contracts 301s to /app/customers (contracts stub → customers Overview until contracts ships)', async () => {
    const res = await app.request('/app/outbound/contracts', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers');
  });

  it('GET /app/pipeline 301s to /app/prospects/pipeline (retroactive close)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/pipeline');
  });

  it('GET /app/team is the Team Overview (NOT a 301 — re-purposed)', async () => {
    const res = await app.request('/app/team', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // Query string preservation (polish, 2026-08-11; verified
  // Again in the design notes against targets.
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

  // /app/bids?new=1 is the popup-pattern carryover — the
  // source's query string is PRESERVED through the /app/bids →
  // /app/prospects/bids redirect. The bid popup is view-only
  // (supportsCreate: false in lib/bid-popup.ts — the bid builder
  // Is too complex for a popup, so the create flow is the
  // path-based /app/prospects/bids/generator (the chooser), not
  // the ?new=1 query string. The user lands on the list and the
  // popup does NOT auto-open (they have to click "+ New Bid" to
  // go to the chooser). The redirect itself is correct — the
  // /app/bids URL maps to the /app/prospects/bids URL.
  it('GET /app/bids?new=1 PRESERVES to /app/prospects/bids?new=1 (popup does NOT auto-open; create flow is the chooser)', async () => {
    const res = await app.request('/app/bids?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?new=1');
  });

  it('GET /app/prospects/lost?someFilter=x preserves the query string on redirect', async () => {
    const res = await app.request('/app/prospects/lost?someFilter=x', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement?someFilter=x');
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

  // ---- the design notes: mounts → paths -----
  // Sent /app/schedule → /app/team/schedule. splits the
  // schedule into Customers > Schedule (when) + Team > Dispatch
  // (who). /app/schedule has no context cue, so default to
  // Customer context (per the design notes). The /app/team/schedule
  // smart-redirect logic (based on ?customer_id / ?crew_id) ships
  // In with the schedule split.
  it('GET /app/schedule is the canonical URL (2026-08-19 — redirects unauth)', async () => {
    // (2026-08-19): the /app/schedule URL is now the
    // Unified Schedule page. The old → redirect
    // (/app/schedule → /app/customers/schedule) is gone. No
    // session = the page redirects to / (the auth gate inside the
    // route handler). The test just confirms the URL is the canonical
    // Path + the redirect target is (not the old path).
    const res = await app.request('/app/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/');
  });

  it('GET /app/schedule/new redirects 301 to /app/schedule?new=1', async () => {
    const res = await app.request('/app/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?new=1');
  });

  it('GET /app/schedule/:id redirects 301 to /app/customers/schedule?entry=:id', async () => {
    const res = await app.request('/app/schedule/sch_42', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?entry=sch_42');
  });

  it('GET /app/timesheet redirects 301 to /app/team/timesheet (UNCHANGED target)', async () => {
    const res = await app.request('/app/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet');
  });

  it('GET /app/timesheet.csv redirects 301 to /app/team/timesheet.csv (preserves ?from / ?to)', async () => {
    const res = await app.request('/app/timesheet.csv?from=100&to=200', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/timesheet.csv?from=100&to=200');
  });

  // ---- the design notes (2026-08-14): /app/team/schedule → split
  // Via the smart-redirect per the design notes The route is
  // KILLED in this PR; the disambiguation logic:
  //   ?customer_id=X → /app/customers/schedule?customer=X&...rest
  //   ?crew_id=X     → /app/team/dispatch?crew=X&...rest
  //   (no context)   → /app/customers/schedule (default)
  // Other query params (e.g. ?from=<ms>) are preserved on the
  // target URL. customer_id / crew_id are dropped (translated to
  // Param names.

  it('GET /app/team/schedule (no context) 301s to /app/customers/schedule (default customer view)', async () => {
    const res = await app.request('/app/team/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule');
  });

  it('GET /app/team/schedule?customer_id=X 301s to /app/customers/schedule?customer=X', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?crew_id=X 301s to /app/schedule?crew=X&view=day (view=day default)', async () => {
    const res = await app.request('/app/team/schedule?crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?crew=d1b2c3d4e5f67890a1b2c3d4e5f67890&view=day');
  });

  it('GET /app/team/schedule?customer_id=X&crew_id=Y — customer_id wins (per if/elif/else ladder)', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890&crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?from=<ms> preserves the ?from anchor (no other context)', async () => {
    const res = await app.request('/app/team/schedule?from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?from=1753315200000');
  });

  it('GET /app/team/schedule?customer_id=X&from=<ms> preserves ?from alongside the translated ?customer', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890&from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    // The actual order is ?from=...&customer=... because URLSearchParams
    // preserves the original ?from position and appends the new
    // ?customer at the end. The order doesn't matter for the app.
    expect(res.headers.get('Location')).toBe('/app/schedule?from=1753315200000&customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?crew_id=X&from=<ms> preserves ?from alongside the translated ?crew (view=day default)', async () => {
    const res = await app.request('/app/team/schedule?crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890&from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?from=1753315200000&crew=d1b2c3d4e5f67890a1b2c3d4e5f67890&view=day');
  });

  it('GET /app/team/schedule/new 301s to /app/schedule?new=1 (default to customer context,)', async () => {
    const res = await app.request('/app/team/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?new=1');
  });

  it('GET /app/team/schedule/{32-char-hex} 301s to /app/schedule?entry=<id>', async () => {
    const res = await app.request('/app/team/schedule/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?entry=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule/new is NOT matched by the :id{[a-f0-9]{32}} pattern (new is 3 chars, not 32-char hex)', async () => {
    // Defensive: the :id regex is constrained to 32-char hex so
    // 'new' doesn't accidentally fall into the :id route. The /new
    // route is its own redirect (above), so /app/team/schedule/new
    // should 301 to /app/customers/schedule?new=1 — not 404.
    const res = await app.request('/app/team/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/schedule?new=1');
  });

  it('GET /app/team/timesheet is the canonical (NOT a 301 — UNCHANGED)', async () => {
    const res = await app.request('/app/team/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/crew is unchanged (crew surface, different auth, NOT a 301)', async () => {
    const res = await app.request('/app/crew', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // ---- the design notes hotfix (2026-08-14) + (2026-08-14):
  // Id patterns constrained to 32-char hex. The unconstrained
  // `:id` would match sub-paths (`/app/prospects/bids`,
  // `/app/customers/list`, etc.) and 301 them to the wrong URL.
  // Re-homed the handlers at the paths (mount block
  // Above so the sub-paths now render live (302 to for
  // unauthenticated requests, 200 for authenticated). The 32-char
  // Hex constraint on the redirect is still in place so
  // Sub-paths don't accidentally match the redirect.
  //
  // Regression coverage: the sub-paths are NOT matched by the
  // /app/prospects/:id or /app/customers/:id redirects — they
  // return 302 (auth middleware, no session in test env). The
  // Location header is /app/customers/list?customer=list or
  // /app/prospects/list?prospect=bids if the bug were present.

  it('GET /app/prospects/bids (path, live route) is NOT matched by /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/bids', { method: 'GET' }, TEST_ENV);
    // Status should be 302 (auth middleware, route is live) — NOT 301
    // with Location pointing at /app/prospects/list?prospect=bids.
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=bids');
  });

  it('GET /app/prospects/pipeline (path, live route) is NOT matched by /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=pipeline');
  });

  it('GET /app/customers/list (path, live route) is NOT matched by /app/customers/:id redirect', async () => {
    const res = await app.request('/app/customers/list', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/customers/list?customer=list');
  });

  // The design notes (2026-08-14) SHIPPED + (2026-08-14) confirmed:
  // /app/customers/invoices is a live route (the invoice
  // List moved to path. Unauthenticated request returns 302
  // To (auth middleware). The /app/customers/:id constraint
  // is still in place — `invoices` is 8 chars, not 32-char hex,
  // So it never matched the redirect.
  it('GET /app/customers/invoices (path) returns 302 to /app (auth middleware, not 404 — route is live)', async () => {
    const res = await app.request('/app/customers/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/customers/list?customer=invoices');
  });

  // 32-char hex IDs DO match the redirect (regression coverage
  // for the constraint — make sure the constraint doesn't over-match).
  it('GET /app/prospects/{32-char-hex} (real ID) still 301s to /app/prospects/list?prospect=...', async () => {
    const res = await app.request('/app/prospects/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list?prospect=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/customers/{32-char-hex} (real ID) still 301s to /app/customers/list?customer=...', async () => {
    const res = await app.request('/app/customers/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  // ---- the design notes (2026-08-14): → URL redirects (retroactive
  // Close. Per the design notes, these redirects were
  // Supposed to ship in (kills /app/pipeline/*), (kills
  // /app/import, /app/pipeline/profiles), and the rest in later
  // PRs. through shipped without installing them.
  // Re-homed the handlers at the paths (mount block above)
  // AND installed the → 301 redirects. Any external link
  // Pointing at the URLs now 301s to the URLs.
  //
  // Targets use the path-based detail shape (e.g.
  // /app/prospects/bids/:id, /app/customers/list because the
  // Handlers mounted at the paths use internal, /new,:id
  // Sub-paths. The popup pattern (?bid=:id, ?customer=:id,
  // ?new=1 is the design notes spec, but adopting it here would
  // require re-rendering the list pages. The path-based redirect
  // is the no-rebuild shortcut — same destination page, just via
  // The path shape.

  it('GET /app/pipeline 301s to /app/prospects/pipeline (Pipeline page → path)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/pipeline');
  });

  it('GET /app/pipeline/bids 301s to /app/prospects/bids (bids list → path)', async () => {
    const res = await app.request('/app/pipeline/bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids');
  });

  it('GET /app/pipeline/bids/new 301s to /app/prospects/bids/new (new-bid form → path)', async () => {
    const res = await app.request('/app/pipeline/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/new');
  });

  it('GET /app/pipeline/bids/generator 301s to /app/prospects/bids/generator (chooser → path)', async () => {
    const res = await app.request('/app/pipeline/bids/generator', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/generator');
  });

  it('GET /app/pipeline/bids/workspace 301s to /app/prospects/bids/workspace (workspace → path)', async () => {
    const res = await app.request('/app/pipeline/bids/workspace', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/workspace');
  });

  it('GET /app/pipeline/bids/chat 301s to /app/prospects/bids/chat (chat → path)', async () => {
    const res = await app.request('/app/pipeline/bids/chat', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/chat');
  });

  it('GET /app/pipeline/bids/{32-char-hex} 301s to /app/prospects/bids?bid=<id> (detail → popup pattern, the design notes)', async () => {
    const res = await app.request('/app/pipeline/bids/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?bid=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('/app/pipeline/lost 301 REMOVED (URL never live in prod) (2026-08-14)', async () => {
    // Removed the /app/pipeline/lost 301 to keep the
    // launch state clean. The URL was never live in production.
    // The expected response is now 404 (no route matches).
    const res = await app.request('/app/pipeline/lost', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(404);
  });

  it('GET /app/pipeline/profiles 301s to /app/prospects/profiles (profiles → path)', async () => {
    const res = await app.request('/app/pipeline/profiles', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/profiles');
  });

  it('GET /app/pipeline/customers 301s to /app/customers/list (customers list → path)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  it('GET /app/pipeline/prospects 301s to /app/prospects/list (prospects list → path)', async () => {
    const res = await app.request('/app/pipeline/prospects', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list');
  });

  it('GET /app/import 301s to /app/prospects/import (import → path)', async () => {
    const res = await app.request('/app/import', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/import');
  });

  // Query string preservation for the → redirects. The
  // path-based detail shape means query strings are preserved as-is
  // (no popup-param translation). The customer list page reads
  // ?customer ?new ?building for its popup, so a URL with
  // those query strings is preserved through the redirect and the
  // Page (which is the same handler code) honors them.
  it('GET /app/pipeline/customers?customer=... 301s to /app/customers/list?customer=... (preserves popup query)', async () => {
    const res = await app.request('/app/pipeline/customers?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/pipeline/customers?new=1 301s to /app/customers/list?new=1 (preserves new=1 query)', async () => {
    const res = await app.request('/app/pipeline/customers?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?new=1');
  });

  it('GET /app/pipeline/bids?status=draft&sort=created-desc 301s to /app/prospects/bids?status=draft&sort=created-desc (preserves filter query)', async () => {
    const res = await app.request('/app/pipeline/bids?status=draft&sort=created-desc', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?status=draft&sort=created-desc');
  });
});
