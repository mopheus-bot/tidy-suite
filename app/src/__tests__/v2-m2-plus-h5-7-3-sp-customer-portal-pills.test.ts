/**
 * v2 M2+ H5.7.3 (2026-08-17) — SP + customer portal topbar
 * "Live" pill tests.
 *
 * Per DB-HARDEN.md §5.25 (H5.7.3 spec): the topbar "Live"
 * pill is extended to the SP portal (`/app/sp*`, uses
 * `.sp-topbar`) + the customer portal (`/portal/*`, uses
 * `.topbar`). The pill is a passive system-health indicator
 * that shows the SSE connection state.
 *
 * The IIFE is the same `topbarPillScript()` helper from
 * `lib/realtime-client.ts` that the office topbar uses
 * (extracted in H5.7.3 to share between render paths). The
 * SSE endpoint accepts any of the 3 session types (office,
 * SP, customer) — the auth resolution happens inline in
 * the /stream handler (no longer a global requireAuth
 * middleware).
 *
 * Test categories:
 *   1. SP topbar — `.realtime-topbar-pill` is rendered
 *      inside `.sp-topbar-right` on the SP pages.
 *   2. SP topbar — the SP route uses `renderShell` with
 *      `env: 'signed-out'`, so the `topbarPillScript()`
 *      IIFE is auto-included via `${topbarPillScript()}`.
 *   3. Customer portal — `.realtime-topbar-pill` is
 *      rendered inside `.topbar` (the portal topbar).
 *   4. Customer portal — the `topbarPillScript()` IIFE is
 *      inlined into the rendered HTML.
 *   5. Customer portal — the `.realtime-topbar-pill` CSS
 *      rules are present in PORTAL_CSS.
 *   6. SSE endpoint — accepts SP session cookies
 *      (`SP_SESSION_COOKIE`).
 *   7. SSE endpoint — accepts customer session cookies
 *      (`CUSTOMER_SESSION_COOKIE`).
 *   8. SSE endpoint — the `resolveSession` helper tries
 *      each session type in order.
 *
 * Per the §5.25 spec, this file has ~10 source-read tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');

const APP_SP_TS = readFileSync(join(APP_DIR, 'src/routes/app-sp.ts'), 'utf-8');
const PORTAL_RENDER_TS = readFileSync(
  join(APP_DIR, 'src/lib/portal-render.ts'),
  'utf-8'
);
const PAGE_TS = readFileSync(join(APP_DIR, 'src/lib/page.ts'), 'utf-8');
const REALTIME_CLIENT_TS = readFileSync(
  join(APP_DIR, 'src/lib/realtime-client.ts'),
  'utf-8'
);
const API_REALTIME_TS = readFileSync(
  join(APP_DIR, 'src/routes/api-realtime.ts'),
  'utf-8'
);

// ============================================================================
// §1. SP topbar — pill HTML
// ============================================================================

describe('H5.7.3 — SP topbar renders the "Live" pill', () => {
  it('the SP job detail page renders a .realtime-topbar-pill inside .sp-topbar-right', () => {
    // v2 M2+ H5.7.2 (2026-08-17) — the pill is now
    // rendered by renderTopbarPill() in lib/realtime-client.ts.
    // The function call is between .sp-topbar-right and the
    // sign-out form. The function generates the pill +
    // popover HTML (a button + the popover div).
    expect(APP_SP_TS).toMatch(
      /class="sp-topbar-right"[\s\S]{0,300}?renderTopbarPill\s*\(/
    );
  });

  it('the SP dashboard page also renders the pill (same pattern as the job detail page)', () => {
    // The H5.7.3 work added the pill to both pages. The
    // H5.7.2 update changed the inline <span> to a
    // renderTopbarPill() function call. Both SP pages call
    // renderTopbarPill() (the count test).
    const matches = APP_SP_TS.match(/renderTopbarPill\s*\(/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });

  it('renderTopbarPill() (called from app-sp.ts) inlines the pill with data-state="connecting" + aria-haspopup', () => {
    // v2 M2+ H5.7.2 — the pill is now a <button> with
    // aria-haspopup="true" (was a <span> with aria-live).
    // The data-state is still "connecting" initially.
    expect(REALTIME_CLIENT_TS).toMatch(
      /<button[^>]*class="realtime-topbar-pill"[\s\S]{0,300}?data-state="connecting"[\s\S]{0,200}?aria-haspopup="true"/
    );
  });
});

// ============================================================================
// §2. SP topbar — topbarPillScript() IIFE is auto-included
// ============================================================================

describe('H5.7.3 — SP topbar inherits the topbarPillScript() IIFE from renderShell', () => {
  it('renderShell calls topbarPillScript() (the IIFE source)', () => {
    // The SP portal uses renderShell (env: 'signed-out').
    // The renderShell function in page.ts inlines the
    // topbarPillScript() output as a separate <script> tag
    // (H5.7.3 extracted the IIFE from the inline script
    // block to a helper). When the SP page renders, the
    // IIFE is auto-included — the SP page doesn't need to
    // import topbarPillScript directly.
    expect(PAGE_TS).toMatch(/\$\{topbarPillScript\(\)\}/);
  });

  it('topbarPillScript is exported from lib/realtime-client.ts', () => {
    expect(REALTIME_CLIENT_TS).toMatch(
      /export\s+function\s+topbarPillScript\s*\(\s*\)/
    );
  });
});

// ============================================================================
// §3. Customer portal — pill HTML
// ============================================================================

describe('H5.7.3 — Customer portal topbar renders the "Live" pill', () => {
  it('renderPortalShell calls renderTopbarPill() inside .topbar', () => {
    // v2 M2+ H5.7.2 (2026-08-17) — the pill is now
    // rendered by renderTopbarPill() in lib/realtime-client.ts.
    // The function call is between the org name + the
    // closing </div> of .topbar.
    //
    // H5.7.4 fix (2026-08-19): the pill render is now
    // gated on `orgName` (only emit the HTML when the
    // customer is signed in). The function call itself
    // appears in a const initializer BEFORE the <div
    // class="topbar">. The emitted `${pillHtml}` lands
    // inside the topbar.
    expect(PORTAL_RENDER_TS).toMatch(/renderTopbarPill\(\{ activityHref/);
    expect(PORTAL_RENDER_TS).toMatch(
      /<div class="topbar">[\s\S]{0,500}?\$\{pillHtml\}/
    );
  });

  it('renderTopbarPill() (called from renderPortalShell) inlines the pill with aria-haspopup', () => {
    // v2 M2+ H5.7.2 — the pill is a <button> with
    // aria-haspopup="true" (the popover semantics). The
    // data-state is still "connecting" initially.
    expect(REALTIME_CLIENT_TS).toMatch(
      /<button[^>]*class="realtime-topbar-pill"[\s\S]{0,300}?data-state="connecting"[\s\S]{0,200}?aria-haspopup="true"/
    );
  });
});

// ============================================================================
// §4. Customer portal — topbarPillScript() IIFE is inlined
// ============================================================================

describe('H5.7.3 — Customer portal inlines the topbarPillScript() IIFE', () => {
  it('renderPortalShell inlines the topbarPillScript() output (separate <script> tag)', () => {
    // The customer portal uses renderPortalShell (not
    // renderShell), so the topbarPillScript() output must
    // be inlined explicitly. The H5.7.3 work added this
    // call after the page content, before </body>.
    //
    // H5.7.4 fix (2026-08-19): the call is now gated on
    // `orgName` (only render when the customer is signed
    // in). On the unauthenticated /portal/login page the
    // SSE stream has no session cookie + the pill tries to
    // connect forever.
    expect(PORTAL_RENDER_TS).toMatch(/orgName \? topbarPillScript\(\)/);
  });

  it('the topbarPillScript call is placed AFTER the page content but BEFORE </body>', () => {
    // Order check: page content first, then the IIFE, then </body>.
    // Use the LAST occurrence of 'topbarPillScript()' (the
    // template-literal call site, NOT the import line at the
    // top of the file).
    const contentIdx = PORTAL_RENDER_TS.indexOf('<div class="page">');
    const pillIdx = PORTAL_RENDER_TS.lastIndexOf('topbarPillScript()');
    const bodyCloseIdx = PORTAL_RENDER_TS.lastIndexOf('</body>');
    expect(contentIdx).toBeGreaterThan(0);
    expect(pillIdx).toBeGreaterThan(contentIdx);
    expect(bodyCloseIdx).toBeGreaterThan(pillIdx);
  });
});

// ============================================================================
// §5. Customer portal — CSS
// ============================================================================

describe('H5.7.3 — Customer portal PORTAL_CSS has the .realtime-topbar-pill rules', () => {
  it('PORTAL_CSS contains the .realtime-topbar-pill base rule', () => {
    expect(PORTAL_RENDER_TS).toMatch(/\.realtime-topbar-pill\s*\{/);
  });

  it('PORTAL_CSS has all 3 states (open / connecting / closed) for the pill', () => {
    expect(PORTAL_RENDER_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="open"\]\s*\{/
    );
    expect(PORTAL_RENDER_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="connecting"\]\s*\{/
    );
    expect(PORTAL_RENDER_TS).toMatch(
      /\.realtime-topbar-pill\[data-state="closed"\]\s*\{/
    );
  });

  it('PORTAL_CSS has the realtime-pulse keyframe animation', () => {
    expect(PORTAL_RENDER_TS).toMatch(/@keyframes\s+realtime-pulse/);
  });
});

// ============================================================================
// §6. SSE endpoint — accepts SP session cookies
// ============================================================================

describe('H5.7.3 — SSE endpoint accepts SP session cookies', () => {
  it('imports SP_SESSION_COOKIE + lookupSpSession from the SP auth module', () => {
    expect(API_REALTIME_TS).toMatch(/SP_SESSION_COOKIE/);
    expect(API_REALTIME_TS).toMatch(/lookupSpSession/);
  });

  it('the resolveSession helper checks the SP cookie', () => {
    expect(API_REALTIME_TS).toMatch(
      /getCookie\(\s*c\s*,\s*SP_SESSION_COOKIE\s*\)/
    );
  });

  it('resolves to userType: "sp" when an SP session is present', () => {
    expect(API_REALTIME_TS).toMatch(
      /userType:\s*['"]sp['"][\s\S]{0,80}?spId/
    );
  });
});

// ============================================================================
// §7. SSE endpoint — accepts customer session cookies
// ============================================================================

describe('H5.7.3 — SSE endpoint accepts customer session cookies', () => {
  it('imports CUSTOMER_SESSION_COOKIE + validateCustomerSession from the customer auth module', () => {
    expect(API_REALTIME_TS).toMatch(/CUSTOMER_SESSION_COOKIE/);
    expect(API_REALTIME_TS).toMatch(/validateCustomerSession/);
  });

  it('the resolveSession helper checks the customer cookie', () => {
    expect(API_REALTIME_TS).toMatch(
      /getCookie\(\s*c\s*,\s*CUSTOMER_SESSION_COOKIE\s*\)/
    );
  });

  it('resolves to userType: "customer" when a customer session is present', () => {
    expect(API_REALTIME_TS).toMatch(
      /userType:\s*['"]customer['"][\s\S]{0,80}?customerId/
    );
  });
});

// ============================================================================
// §8. SSE endpoint — resolveSession tries each session type in order
// ============================================================================

describe('H5.7.3 — resolveSession tries each session type in order', () => {
  it('tries office auth first via createAuth + ba.api.getSession (inline better-auth lookup)', () => {
    // v2 M2+ H5.7.3 (2026-08-17) — the requireAuth middleware
    // is no longer applied globally. The resolveSession
    // function does the office auth INLINE via createAuth
    // + ba.api.getSession (rather than relying on the
    // requireAuth middleware to populate c.get('user') +
    // c.get('org')). The inline approach lets the function
    // fall through to SP/customer auth if office auth fails
    // (which a global requireAuth middleware can't do
    // because it returns 401 on no session).
    const fnIdx = API_REALTIME_TS.indexOf('async function resolveSession');
    expect(fnIdx).toBeGreaterThan(0);
    const slice = API_REALTIME_TS.substring(fnIdx, fnIdx + 1500);
    expect(slice).toMatch(/createAuth\(\s*c\.env\s*\)/);
    expect(slice).toMatch(/ba\.api\.getSession/);
  });

  it('falls through to SP auth if office auth fails', () => {
    const fnIdx = API_REALTIME_TS.indexOf('async function resolveSession');
    const slice = API_REALTIME_TS.substring(fnIdx, fnIdx + 4000);
    const officeIdx = slice.indexOf("userType: 'office'");
    const spIdx = slice.indexOf("userType: 'sp'");
    expect(officeIdx).toBeGreaterThan(0);
    expect(spIdx).toBeGreaterThan(0);
    expect(officeIdx).toBeLessThan(spIdx);
  });

  it('falls through to customer auth if both office + SP fail', () => {
    const fnIdx = API_REALTIME_TS.indexOf('async function resolveSession');
    const slice = API_REALTIME_TS.substring(fnIdx, fnIdx + 5000);
    const spIdx = slice.indexOf("userType: 'sp'");
    const customerIdx = slice.indexOf("userType: 'customer'");
    expect(spIdx).toBeGreaterThan(0);
    expect(customerIdx).toBeGreaterThan(0);
    expect(spIdx).toBeLessThan(customerIdx);
  });
});

// ============================================================================
// H5.7.4 fix (2026-08-19) — gate the portal pill on the customer being signed in.
//
// Symptom this fixes: /portal/login showed the realtime topbar pill with
// "Connecting…" forever — the SSE stream requires a session cookie. The
// pill was visible on every renderPortalShell() call, including the
// unauthenticated login surface. The fix: only render the pill when
// `orgName` is set (a proxy for "customer is authenticated"). Authenticated
// customer pages (dashboard, bids, invoices, services, messages) pass
// `orgName`. The unauthenticated login page + the customer settings
// sub-pages pass `orgName: null` (per the existing convention) — none of
// them need a realtime pill.
// ============================================================================

describe('H5.7.4 fix (2026-08-19) — renderPortalShell gates the realtime pill on orgName', () => {
  it('the pill render is wrapped in a ternary on orgName (not unconditional)', () => {
    // Locate the pill render line in renderPortalShell.
    const fnIdx = PORTAL_RENDER_TS.indexOf('export function renderPortalShell');
    // Slice the FULL function — it's ~600 chars after the
    // function start.
    const fnEnd = PORTAL_RENDER_TS.indexOf('\n}', fnIdx);
    const slice = PORTAL_RENDER_TS.substring(fnIdx, fnEnd);
    // The pill HTML variable is gated — `orgName ? ... : ''`.
    expect(slice).toMatch(/orgName \? renderTopbarPill/);
    expect(slice).not.toMatch(/\$\{renderTopbarPill\(\{ activityHref/);
  });

  it('the topbarPillScript() IIFE is also gated on orgName', () => {
    const fnIdx = PORTAL_RENDER_TS.indexOf('export function renderPortalShell');
    const fnEnd = PORTAL_RENDER_TS.indexOf('\n}', fnIdx);
    const slice = PORTAL_RENDER_TS.substring(fnIdx, fnEnd);
    // The IIFE is emitted after the body close; it must NOT
    // run on unauthenticated pages (it would try to open an
    // SSE connection with no cookie).
    expect(slice).toMatch(/orgName \? topbarPillScript\(\)/);
  });

  it('the portal /login route passes orgName: null (so the pill is hidden)', () => {
    // Verify the route handler convention is consistent — the
    // login route passes `orgName: null`, which is the trigger
    // for the pill gate. This is the upstream contract.
    const portalRoute = readFileSync(
      join(APP_DIR, 'src/routes/portal.ts'),
      'utf-8',
    );
    // The /login route handler is at the top of the routes.
    // Look for the login renderLoginPage call.
    const loginIdx = portalRoute.indexOf("renderPortalShell({ title: 'Sign in'");
    expect(loginIdx).toBeGreaterThan(0);
    const slice = portalRoute.substring(loginIdx, loginIdx + 200);
    expect(slice).toMatch(/orgName: null/);
  });
});
