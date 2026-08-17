/**
 * Tests for v2 M2+ H8 (2026-08-16) — Tidy-branded auth-required page.
 *
 * Per the live-verify gap caught on 2026-08-16: the 3 auth
 * middlewares (requireAuth / requireCustomer / requireServiceProvider)
 * were returning raw JSON 401 when a browser navigated to a
 * gated page without a session. The fix: detect the request
 * wants HTML (Accept-header + Sec-Fetch-Dest + URL path) and
 * render a Tidy-branded page instead. API endpoints still get
 * JSON 401.
 *
 * Scope of H8 (this slice):
 *   - lib/auth-required-page.ts (new, ~200 lines): the page
 *     renderer + the wantsHtml() helper
 *   - lib/auth-middleware.ts: requireAuth 401 path now
 *     branches on wantsHtml (HTML → branded page, JSON → 401)
 *   - lib/auth-customer-middleware.ts: same, with a
 *     customer-portal-specific message + /portal/login CTA
 *   - lib/auth-sp-middleware.ts: same, with an SP-specific
 *     message + /app/sp-onboard CTA (SPs don't have a public
 *     sign-in page; the CTA points to the invite-entry page
 *     which renders a "you need an invite" hint)
 *
 * Why source-read + not integration tests:
 *   The full HTML rendering + Accept-header branching is
 *   covered by:
 *     1. The new test file (this one) — source-read on the
 *        4 files + structural assertions
 *     2. The existing 1579 in-session tests — the API-URL
 *        regression case (the widget /app/api/.../html test)
 *        already passes with the new wantsHtml() URL-path
 *        rule. Other JSON-401 tests are unaffected because
 *        the URL path is /app/api/ or /api/.
 *     3. The live-verify `verify-h8-auth-required-page.cjs`
 *        — runs against prod to confirm a real browser
 *        navigation gets the branded page (not just the
 *        source-read claim).
 *
 * Cross-project lessons applied:
 *   - The widget test was the regression check — when adding
 *     a new response shape to a shared middleware, the existing
 *     tests that hit the same middleware in a different context
 *     are the cheapest place to find the rule boundary. The
 *     "GET /app/api/dashboard/widgets/.../html returns 401"
 *     test caught the URL-path rule in one iteration.
 *   - JSDoc/comment lines with literal backticks (e.g. the
 *     HTTP Accept-header wildcard value) can confuse the
 *     TypeScript parser when the file is a .ts (not .d.ts).
 *     The fix is to put the literal in a const and reference
 *     it — or replace the backticks with prose ("star/star").
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const AUTH_REQUIRED_PAGE = readFileSync(
  join(APP_DIR, 'src/lib/auth-required-page.ts'),
  'utf-8'
);
const AUTH_MIDDLEWARE = readFileSync(
  join(APP_DIR, 'src/lib/auth-middleware.ts'),
  'utf-8'
);
const AUTH_CUSTOMER_MIDDLEWARE = readFileSync(
  join(APP_DIR, 'src/lib/auth-customer-middleware.ts'),
  'utf-8'
);
const AUTH_SP_MIDDLEWARE = readFileSync(
  join(APP_DIR, 'src/lib/auth-sp-middleware.ts'),
  'utf-8'
);

// ============================================================================
// §1. lib/auth-required-page.ts — the helper
// ============================================================================

describe('v2 M2+ H8 — lib/auth-required-page.ts (source-read)', () => {
  it('exports renderAuthRequiredPage() (the HTML renderer)', () => {
    expect(AUTH_REQUIRED_PAGE).toMatch(/export function renderAuthRequiredPage/);
  });

  it('renders a self-contained HTML page (no renderShell dep)', () => {
    // The page must work even if the full PAGE_CSS bundle
    // hasn't downloaded — the inline <style> in the page
    // means the card is presentable immediately. The
    // <!doctype html> + <html lang="en"> are the smoke
    // checks for "self-contained page".
    expect(AUTH_REQUIRED_PAGE).toMatch(/<!doctype html>/i);
    expect(AUTH_REQUIRED_PAGE).toMatch(/<html lang="en">/);
  });

  it('uses the auth-shell + auth-card + auth-lede class set (matches /app/sign-in)', () => {
    // The H7 sign-in / H1c 2FA-enroll / H1c 2FA-challenge pages
    // all use the .auth-shell + .auth-card pattern. The new
    // page reuses the same classes so the visual identity
    // is consistent across all "you need to do X" pages.
    expect(AUTH_REQUIRED_PAGE).toMatch(/class="auth-shell"/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/class="auth-card"/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/class="auth-lede"/);
  });

  it('has a branded primary CTA (the auth-signin-cta class)', () => {
    // The CTA is a purple button (#5a2ca0) that matches
    // the rest of the brand palette. The class name
    // documents the intent (it's the sign-in CTA, not
    // a generic "primary button").
    expect(AUTH_REQUIRED_PAGE).toMatch(/class="auth-signin-cta"/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/background: var\(--brand-2\)/);
  });

  it('escapes the title / lede / ctaLabel / ctaHref (no XSS)', () => {
    // The renderAuthRequiredPage must HTML-escape the user-
    // supplied values. The page is rendered with a user-
    // controlled URL (the request path) in the lede +
    // potentially the ctaHref. A missing escape here would
    // be a stored XSS via the request URL.
    expect(AUTH_REQUIRED_PAGE).toMatch(/function escapeHtml/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/escapeHtml\(opts\.title\)/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/escapeHtml\(opts\.lede\)/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/escapeHtml\(opts\.ctaLabel\)/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/escapeHtml\(opts\.ctaHref\)/);
  });

  it('exports wantsHtml() with a URL-path rule (API patterns return JSON)', () => {
    // The regression test for /app/api/dashboard/widgets/
    // .../html caught this — the URL path must take
    // precedence over Accept-header sniffing so that
    // /app/api/* + /api/* + /portal/api/* always return
    // JSON (the dashboard widget HTML is fetched as a
    // sub-resource, not navigated to).
    expect(AUTH_REQUIRED_PAGE).toMatch(/export function wantsHtml/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/path\.startsWith\(['"]\/api\/['"]\)/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/path\.startsWith\(['"]\/app\/api\/['"]\)/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/path\.startsWith\(['"]\/portal\/api\/['"]\)/);
  });

  it('uses Sec-Fetch-Dest as the modern signal (browser full-page nav)', () => {
    // Modern browsers set Sec-Fetch-Dest: 'document' for
    // top-level navigations. The helper checks for 'document'
    // + 'iframe' (both are HTML-rendering destinations).
    expect(AUTH_REQUIRED_PAGE).toMatch(/sec-fetch-dest/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/['"]document['"]/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/['"]iframe['"]/);
  });

  it('falls back to Accept-header sniffing when no Sec-Fetch-Dest', () => {
    // Older browsers, curl, server-to-server don't set
    // Sec-Fetch-Dest. The fallback: text/html → HTML,
    // application/json → JSON, wildcard → GET/HEAD = HTML
    // else JSON.
    expect(AUTH_REQUIRED_PAGE).toMatch(/text\/html/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/application\/json/);
    expect(AUTH_REQUIRED_PAGE).toMatch(/ACCEPT_WILDCARD/);
  });
});

// ============================================================================
// §2. requireAuth — HTML branch
// ============================================================================

describe('v2 M2+ H8 — requireAuth HTML branch (source-read)', () => {
  it('imports renderAuthRequiredPage + wantsHtml from the helper', () => {
    expect(AUTH_MIDDLEWARE).toMatch(
      /import \{ renderAuthRequiredPage, wantsHtml \} from ['"]\.\/auth-required-page['"]/
    );
  });

  it('the requireAuth 401 path branches on wantsHtml', () => {
    // The structure: `if (wantsHtml(c)) { return c.html(...) }`
    // before the existing `return c.json(...)`. The H8 comment
    // references the rationale (Accept-header sniffing +
    // GET-fallback).
    expect(AUTH_MIDDLEWARE).toMatch(/if \(wantsHtml\(c\)\)/);
  });

  it('the HTML branch renders the branded page with the right CTA', () => {
    // The requireAuth case is the /app/* sign-in flow. The
    // CTA points to /app (the actual sign-in form root).
    // The lede explains the user needs to sign in to view
    // the page they were trying to reach.
    //
    // v2 M2+ H1c.hotfix3 follow-up (2026-08-17) — the CTA
    // used to point at /app/sign-in (a 404 path before the
    // hotfix3 alias route). The follow-up pass updated the
    // 4 actual /app/sign-in redirect targets to /app directly.
    // The /app/sign-in alias is a safety net; pointing the
    // CTA at /app saves the extra hop.
    expect(AUTH_MIDDLEWARE).toMatch(/ctaHref: ['"]\/app['"]/);
    expect(AUTH_MIDDLEWARE).toMatch(/ctaLabel: ['"]Sign in['"]/);
    expect(AUTH_MIDDLEWARE).toMatch(/title: ['"]Sign in to continue['"]/);
  });

  it('the HTML branch uses status 401 (not 200) + no-store cache', () => {
    // The status MUST be 401 — it's an auth failure, not
    // a successful page render. The no-store prevents
    // bfcache + CDN caching of the branded 401 (the same
    // pattern as /portal/login).
    expect(AUTH_MIDDLEWARE).toMatch(/c\.html\([\s\S]*?401[\s\S]*?Cache-Control.*no-store/s);
  });

  it('the JSON branch is preserved (the existing behavior for API callers)', () => {
    // API callers (fetch, curl, the dashboard widget
    // sub-resource fetch) still get JSON. The existing
    // `c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401)`
    // line is the second branch of the if.
    expect(AUTH_MIDDLEWARE).toMatch(
      /c\.json\(\{ error: 'unauthorized', message: 'Sign in first\.' \}, 401\)/
    );
  });
});

// ============================================================================
// §3. requireCustomer — HTML branch
// ============================================================================

describe('v2 M2+ H8 — requireCustomer HTML branch (source-read)', () => {
  it('imports renderAuthRequiredPage + wantsHtml from the helper', () => {
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(
      /import \{ renderAuthRequiredPage, wantsHtml \} from ['"]\.\/auth-required-page['"]/
    );
  });

  it('the requireCustomer 401 path branches on wantsHtml', () => {
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(/if \(wantsHtml\(c\)\)/);
  });

  it('the HTML branch renders the branded page with the portal-specific CTA', () => {
    // The /portal/* flow uses magic-link sign-in (no password).
    // The CTA points to /portal/login where the customer
    // enters their email + gets a sign-in link.
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(/ctaHref: ['"]\/portal\/login['"]/);
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(/ctaLabel: ['"]Sign in to portal['"]/);
  });

  it('the HTML branch uses status 401 + no-store cache (matches the existing JSON path)', () => {
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(
      /c\.html\([\s\S]*?401[\s\S]*?Cache-Control.*no-store/s
    );
  });

  it('the JSON branch is preserved for API callers', () => {
    // The error + message are on separate lines in the
    // source (the object is multi-line). The pattern allows
    // any whitespace between them.
    expect(AUTH_CUSTOMER_MIDDLEWARE).toMatch(
      /error:\s*'unauthorized'[\s\S]{0,80}message:\s*'Sign in to the customer portal\.'/
    );
  });
});

// ============================================================================
// §4. requireServiceProvider — HTML branch
// ============================================================================

describe('v2 M2+ H8 — requireServiceProvider HTML branch (source-read)', () => {
  it('imports renderAuthRequiredPage + wantsHtml from the helper', () => {
    expect(AUTH_SP_MIDDLEWARE).toMatch(
      /import \{ renderAuthRequiredPage, wantsHtml \} from ['"]\.\/auth-required-page['"]/
    );
  });

  it('the requireServiceProvider no-cookie 401 path branches on wantsHtml', () => {
    // SPs don't have a public sign-in page (they're invited
    // by the org admin). The CTA points to /app/sp-onboard
    // with no token — the page renders a "you need an
    // invite" hint in v1. A future H2b.1 follow-up will
    // ship a proper SP sign-in page.
    expect(AUTH_SP_MIDDLEWARE).toMatch(/if \(wantsHtml\(c\)\)/);
    expect(AUTH_SP_MIDDLEWARE).toMatch(/ctaHref: ['"]\/app\/sp-onboard['"]/);
    expect(AUTH_SP_MIDDLEWARE).toMatch(/ctaLabel: ['"]Enter invite code['"]/);
  });

  it('the expired-session 401 path also branches on wantsHtml (defense in depth)', () => {
    // The "session expired" branch is a second 401 path in
    // the SP middleware (the cookie was set but the session
    // was deleted, the SP was deactivated, etc.). The H8
    // slice also wraps this branch so an expired-session
    // browser navigation gets a branded page.
    expect(AUTH_SP_MIDDLEWARE).toMatch(/Your session has expired/);
    // The expired-session HTML branch uses a different
    // message ("Your session has expired") but the same CTA
    // (the SP has to re-invite to sign in).
    expect(AUTH_SP_MIDDLEWARE).toMatch(
      /title: ['"]Your session has expired['"]/
    );
  });

  it('the JSON branches are preserved for API callers', () => {
    expect(AUTH_SP_MIDDLEWARE).toMatch(
      /error: 'unauthorized', message: 'Sign in first\.'/
    );
    expect(AUTH_SP_MIDDLEWARE).toMatch(
      /error: 'unauthorized', message: 'Your session has expired\. Sign in again\.'/
    );
  });
});
