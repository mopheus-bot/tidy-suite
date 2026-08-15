/**
 * NAV-RESTRUCTURE PR 2 (2026-08-11) + PR 5 (2026-08-12) + IA-V3 PR 0 (2026-08-14): the URL moves.
 *
 * V2 (PR 2 + PR 4 + PR 5): the new canonical URLs were /app/pipeline/* (PR 2),
 * /app/team/* (PR 4), and /app/outbound/* (PR 5). The legacy URLs
 * (/app/customers, /app/bids, /app/invoices, /app/money) 301'd to the V2
 * canonical.
 *
 * V3 (IA-V3 PR 0 + PR-0A, 2026-08-14): the V2→V3 redirect map per
 * docs/IA-V3.md §7.2. The legacy URLs now 301 DIRECTLY to the V3
 * canonical (single hop — no chain through V2 paths). V3 paths:
 *   - /app/customers       → /app/customers/list
 *   - /app/customers/:id   → /app/customers/list?customer=:id (popup)
 *   - /app/prospects       → /app/prospects/list
 *   - /app/prospects/:id   → /app/prospects/list?prospect=:id (popup)
 *   - /app/bids            → /app/prospects/bids
 *   - /app/bids/new        → /app/prospects/bids/generator (V3 chooser — bid popup is view-only)
 *   - /app/bids/:id        → /app/prospects/bids?bid=:id (popup)
 *   - /app/profiles        → /app/prospects/profiles
 *   - /app/lost-bids       → /app/prospects/reengagement
 *   - /app/prospects/lost  → /app/prospects/reengagement (v2 M1 PR2 2026-08-14)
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
  // /app/customers and /app/prospects were V0 paths that pointed
  // at the V2 customers/prospects data table. PR-B (2026-08-14)
  // re-purposed these V0 paths to be the V3 Overview pages (same
  // URL, new meaning). The V0→V3 redirect that PR-0 installed
  // (to /app/customers/list and /app/prospects/list) is removed
  // because it would loop (V0 path = V3 path = the Overview). The
  // V3 data table still lives at /app/customers/list and
  // /app/prospects/list but is reachable from the Overview
  // (the popup pattern per IA-V3.md §3).
  //
  // Tests: V0 /app/prospects and V0 /app/customers now return
  // 302 (auth middleware redirects unauthenticated requests to
  // /). The auth redirect is the expected first step in the
  // unauthenticated test path; the Overview is reachable for
  // authenticated users.

  // /app/customers/:id → /app/customers/list?customer=:id (V3 popup pattern)
  it('GET /app/customers/:id redirects 301 to /app/customers/list?customer=:id', async () => {
    const res = await app.request('/app/customers/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list?customer=a1b2c3d4e5f67890a1b2c3d4e5f67890');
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

  // /app/bids/new → /app/prospects/bids/generator (V3 chooser —
  // the create entry point). The bid popup is view-only
  // (supportsCreate: false in lib/bid-popup.ts — the bid builder
  // is too complex for a popup), so the create flow goes to the
  // path-based chooser, which 302s to the workspace (free) or
  // chat (paid). IA-V3.md §14.7a.
  it('GET /app/bids/new redirects 301 to /app/prospects/bids/generator (V3 chooser)', async () => {
    const res = await app.request('/app/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/generator');
  });

  // /app/bids/:id → /app/prospects/bids?bid=<id> (V3 popup
  // pattern — IA-V3.md §3, §7.1, §14.7a). The entity-popup
  // script reads the ?bid=<id> query param and opens the shared
  // bid popup (lib/bid-popup.ts). The popup is the canonical V3
  // view; the path-based /:id route stays live as the "View full
  // details" fallback.
  it('GET /app/bids/:id redirects 301 to /app/prospects/bids?bid=<id> (V3 popup pattern)', async () => {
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

  // /app/lost-bids → /app/prospects/reengagement
  // v2 M1 PR2 (2026-08-14): renamed from /app/prospects/lost to
  // /app/prospects/reengagement. The old /app/prospects/lost URL
  // 301s to the new path (test below).
  it('GET /app/lost-bids redirects 301 to /app/prospects/reengagement', async () => {
    const res = await app.request('/app/lost-bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement');
  });

  it('GET /app/prospects/lost redirects 301 to /app/prospects/reengagement', async () => {
    const res = await app.request('/app/prospects/lost', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement');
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

  // The V2 canonical URLs were NOT redirects in PR-0; the V2→V3
  // redirects were deferred to PR-A through PR-G per IA-V3.md §9.5.
  // PR-0A (2026-08-14) retroactively closes that deferral: the V2
  // URLs now 301 to the V3 URLs (the V2 handlers are re-homed at
  // the V3 paths in the mount block above). The /app/team path is
  // the one exception — it's re-purposed as the V3 Team Overview
  // (see the test below).
  it('GET /app/pipeline/customers 301s to /app/customers/list (PR-0A retroactive close of §9.5.1)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  // IA-V3 PR-D (2026-08-14) SHIPPED: /app/outbound now 301s to
  // /app/customers/comms (the V3 default — V2 hub becomes
  // Customers > Comms). The PR-0 comment "V2→V3 redirect ships
  // in PR-D" was a placeholder; the redirect is now in place.
  it('GET /app/outbound 301s to /app/customers/comms (V2 hub → V3 default)', async () => {
    const res = await app.request('/app/outbound', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/comms');
  });

  // IA-V3 PR-D (2026-08-14) SHIPPED: /app/outbound/invoices now
  // 301s to /app/customers/invoices (the V3 path). The V2
  // invoice list moved to the V3 surface; the V2 detail page
  // is killed (the V3 popup is the only detail path).
  it('GET /app/outbound/invoices 301s to /app/customers/invoices', async () => {
    const res = await app.request('/app/outbound/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices');
  });

  it('GET /app/outbound/invoices/{32-char-hex} 301s to /app/customers/invoices?invoice=<id> (V2 detail → V3 popup)', async () => {
    const res = await app.request('/app/outbound/invoices/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/invoices?invoice=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/outbound/contracts 301s to /app/customers (V2 contracts stub → V3 customers Overview until V3 contracts ships)', async () => {
    const res = await app.request('/app/outbound/contracts', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers');
  });

  it('GET /app/pipeline 301s to /app/prospects/pipeline (PR-0A retroactive close of §9.5.1)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/pipeline');
  });

  it('GET /app/team is the V3 Team Overview (NOT a 301 — re-purposed in PR-B)', async () => {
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

  // /app/bids?new=1 is the V0 popup-pattern carryover — the
  // source's query string is PRESERVED through the /app/bids →
  // /app/prospects/bids redirect. The bid popup is view-only
  // (supportsCreate: false in lib/bid-popup.ts — the bid builder
  // is too complex for a popup), so the V3 create flow is the
  // path-based /app/prospects/bids/generator (the chooser), not
  // the ?new=1 query string. The user lands on the list and the
  // popup does NOT auto-open (they have to click "+ New bid" to
  // go to the chooser). The redirect itself is correct — the
  // V0 /app/bids URL maps to the V3 /app/prospects/bids URL.
  it('GET /app/bids?new=1 PRESERVES to /app/prospects/bids?new=1 (popup does NOT auto-open; create flow is the chooser)', async () => {
    const res = await app.request('/app/bids?new=1', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?new=1');
  });

  it('GET /app/lost-bids?someFilter=x preserves the query string on redirect', async () => {
    const res = await app.request('/app/lost-bids?someFilter=x', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement?someFilter=x');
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

  // ----- IA-V3 PR-C (2026-08-14): V2 /app/team/schedule → V3 split
  // via the smart-redirect per IA-V3.md §7.2.1. The V2 route is
  // KILLED in this PR; the disambiguation logic:
  //   ?customer_id=X → /app/customers/schedule?customer=X&...rest
  //   ?crew_id=X     → /app/team/dispatch?crew=X&...rest
  //   (no context)   → /app/customers/schedule (default)
  // Other query params (e.g. ?from=<ms>) are preserved on the
  // target URL. customer_id / crew_id are dropped (translated to
  // V3 param names).

  it('GET /app/team/schedule (no context) 301s to /app/customers/schedule (default customer view)', async () => {
    const res = await app.request('/app/team/schedule', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule');
  });

  it('GET /app/team/schedule?customer_id=X 301s to /app/customers/schedule?customer=X', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?crew_id=X 301s to /app/team/dispatch?crew=X', async () => {
    const res = await app.request('/app/team/schedule?crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/dispatch?crew=d1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?customer_id=X&crew_id=Y — customer_id wins (per §7.2.1 if/elif/else ladder)', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890&crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?from=<ms> preserves the ?from anchor (no other context)', async () => {
    const res = await app.request('/app/team/schedule?from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?from=1753315200000');
  });

  it('GET /app/team/schedule?customer_id=X&from=<ms> preserves ?from alongside the translated ?customer', async () => {
    const res = await app.request('/app/team/schedule?customer_id=c1b2c3d4e5f67890a1b2c3d4e5f67890&from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    // The actual order is ?from=...&customer=... because URLSearchParams
    // preserves the original ?from position and appends the new
    // ?customer at the end. The order doesn't matter for the app.
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?from=1753315200000&customer=c1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule?crew_id=X&from=<ms> preserves ?from alongside the translated ?crew', async () => {
    const res = await app.request('/app/team/schedule?crew_id=d1b2c3d4e5f67890a1b2c3d4e5f67890&from=1753315200000', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/team/dispatch?from=1753315200000&crew=d1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule/new 301s to /app/customers/schedule?new=1 (default to customer context)', async () => {
    const res = await app.request('/app/team/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?new=1');
  });

  it('GET /app/team/schedule/{32-char-hex} 301s to /app/customers/schedule?entry=<id> (default to customer context)', async () => {
    const res = await app.request('/app/team/schedule/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?entry=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/team/schedule/new is NOT matched by the :id{[a-f0-9]{32}} pattern (new is 3 chars, not 32-char hex)', async () => {
    // Defensive: the :id regex is constrained to 32-char hex so
    // 'new' doesn't accidentally fall into the :id route. The /new
    // route is its own redirect (above), so /app/team/schedule/new
    // should 301 to /app/customers/schedule?new=1 — not 404.
    const res = await app.request('/app/team/schedule/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/schedule?new=1');
  });

  it('GET /app/team/timesheet is the V2 canonical (NOT a 301 — UNCHANGED in V3)', async () => {
    const res = await app.request('/app/team/timesheet', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  it('GET /app/crew is unchanged (crew surface, different auth, NOT a 301)', async () => {
    const res = await app.request('/app/crew', { method: 'GET' }, TEST_ENV);
    expect(res.status).not.toBe(301);
  });

  // ----- IA-V3 PR 0 hotfix (2026-08-14) + PR-0A (2026-08-14):
  // V0 :id patterns constrained to 32-char hex. The unconstrained
  // `:id` would match V3 sub-paths (`/app/prospects/bids`,
  // `/app/customers/list`, etc.) and 301 them to the wrong URL.
  // PR-0A re-homed the V2 handlers at the V3 paths (mount block
  // above) so the V3 sub-paths now render live (302 to / for
  // unauthenticated requests, 200 for authenticated). The 32-char
  // hex constraint on the V0 redirect is still in place so V3
  // sub-paths don't accidentally match the V0 redirect.
  //
  // Regression coverage: the V3 sub-paths are NOT matched by the
  // V0 /app/prospects/:id or /app/customers/:id redirects — they
  // return 302 (auth middleware, no session in test env). The
  // Location header is /app/customers/list?customer=list or
  // /app/prospects/list?prospect=bids if the bug were present.

  it('GET /app/prospects/bids (V3 path, live route in PR-0A) is NOT matched by V0 /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/bids', { method: 'GET' }, TEST_ENV);
    // Status should be 302 (auth middleware, route is live) — NOT 301
    // with Location pointing at /app/prospects/list?prospect=bids.
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=bids');
  });

  it('GET /app/prospects/pipeline (V3 path, live route in PR-0A) is NOT matched by V0 /app/prospects/:id redirect', async () => {
    const res = await app.request('/app/prospects/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/prospects/list?prospect=pipeline');
  });

  it('GET /app/customers/list (V3 path, live route in PR-0A) is NOT matched by V0 /app/customers/:id redirect', async () => {
    const res = await app.request('/app/customers/list', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
    expect(res.headers.get('Location')).not.toBe('/app/customers/list?customer=list');
  });

  // IA-V3 PR-D (2026-08-14) SHIPPED + PR-0A (2026-08-14) confirmed:
  // /app/customers/invoices is a live V3 route (the V2 invoice
  // list moved to V3 path). Unauthenticated request returns 302
  // to / (auth middleware). The V0 /app/customers/:id constraint
  // is still in place — `invoices` is 8 chars, not 32-char hex,
  // so it never matched the V0 redirect.
  it('GET /app/customers/invoices (V3 path) returns 302 to /app (auth middleware, not 404 — route is live in PR-D)', async () => {
    const res = await app.request('/app/customers/invoices', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/app');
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

  // ----- IA-V3 PR-0A (2026-08-14): V2 → V3 URL redirects (retroactive
  // close of §9.5.1). Per IA-V3.md §9.5.1, these redirects were
  // supposed to ship in PR-A (kills /app/pipeline/*), PR-B (kills
  // /app/import, /app/pipeline/profiles), and the rest in later
  // PRs. PR-A through PR-E shipped without installing them. PR-0A
  // re-homed the V2 handlers at the V3 paths (mount block above)
  // AND installed the V2→V3 301 redirects. Any external link
  // pointing at the V2 URLs now 301s to the V3 URLs.
  //
  // Targets use the V2 path-based detail shape (e.g.
  // /app/prospects/bids/:id, /app/customers/list) because the V2
  // handlers mounted at the V3 paths use internal /, /new, /:id
  // sub-paths. The V3 popup pattern (?bid=:id, ?customer=:id,
  // ?new=1) is the IA-V3.md spec, but adopting it here would
  // require re-rendering the list pages. The path-based redirect
  // is the no-rebuild shortcut — same destination page, just via
  // the V2 path shape.

  it('GET /app/pipeline 301s to /app/prospects/pipeline (V2 Pipeline page → V3 path)', async () => {
    const res = await app.request('/app/pipeline', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/pipeline');
  });

  it('GET /app/pipeline/bids 301s to /app/prospects/bids (V2 bids list → V3 path)', async () => {
    const res = await app.request('/app/pipeline/bids', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids');
  });

  it('GET /app/pipeline/bids/new 301s to /app/prospects/bids/new (V2 new-bid form → V3 path)', async () => {
    const res = await app.request('/app/pipeline/bids/new', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/new');
  });

  it('GET /app/pipeline/bids/generator 301s to /app/prospects/bids/generator (V2 chooser → V3 path)', async () => {
    const res = await app.request('/app/pipeline/bids/generator', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/generator');
  });

  it('GET /app/pipeline/bids/workspace 301s to /app/prospects/bids/workspace (V2 workspace → V3 path)', async () => {
    const res = await app.request('/app/pipeline/bids/workspace', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/workspace');
  });

  it('GET /app/pipeline/bids/chat 301s to /app/prospects/bids/chat (V2 chat → V3 path)', async () => {
    const res = await app.request('/app/pipeline/bids/chat', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids/chat');
  });

  it('GET /app/pipeline/bids/{32-char-hex} 301s to /app/prospects/bids?bid=<id> (V2 detail → V3 popup pattern, IA-V3 §3)', async () => {
    const res = await app.request('/app/pipeline/bids/a1b2c3d4e5f67890a1b2c3d4e5f67890', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/bids?bid=a1b2c3d4e5f67890a1b2c3d4e5f67890');
  });

  it('GET /app/pipeline/lost 301s to /app/prospects/reengagement (V2 lost → V3 → v2 M1 PR2 path)', async () => {
    const res = await app.request('/app/pipeline/lost', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/reengagement');
  });

  it('GET /app/pipeline/profiles 301s to /app/prospects/profiles (V2 profiles → V3 path)', async () => {
    const res = await app.request('/app/pipeline/profiles', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/profiles');
  });

  it('GET /app/pipeline/customers 301s to /app/customers/list (V2 customers list → V3 path)', async () => {
    const res = await app.request('/app/pipeline/customers', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/customers/list');
  });

  it('GET /app/pipeline/prospects 301s to /app/prospects/list (V2 prospects list → V3 path)', async () => {
    const res = await app.request('/app/pipeline/prospects', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/list');
  });

  it('GET /app/import 301s to /app/prospects/import (V2 import → V3 path)', async () => {
    const res = await app.request('/app/import', { method: 'GET' }, TEST_ENV);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('/app/prospects/import');
  });

  // Query string preservation for the V2→V3 redirects. The
  // path-based detail shape means query strings are preserved as-is
  // (no popup-param translation). The customer list page reads
  // ?customer / ?new / ?building for its popup, so a V2 URL with
  // those query strings is preserved through the redirect and the
  // V3 page (which is the same handler code) honors them.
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
