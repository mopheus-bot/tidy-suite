/**
 * v2 M2+ H8 (2026-08-16) — Tidy-branded "auth required" page.
 *
 * Per the live-verify gap caught on 2026-08-16: the 3 auth
 * middlewares (requireAuth / requireCustomer / requireServiceProvider)
 * were returning raw JSON 401 when a browser navigated to a
 * gated page without a session. The fix: detect the request
 * wants HTML (Accept: text/html) and render this Tidy-branded
 * page instead.
 *
 * Why a self-contained page (NOT a 302 redirect):
 *   - The SP case (requireServiceProvider) has no public sign-in
 *     page. /app/sp-onboard is invite-only. Redirecting there
 *     shows the wrong form. A self-contained page with a
 *     "Contact your org admin" message is the right UX.
 *   - /portal/login is the right destination for requireCustomer,
 *     but the SP case is asymmetric. One page that handles all 3
 *     user types keeps the UX consistent.
 *   - Redirecting to /app/sign-in for requireAuth would work,
 *     but the user typed a specific path; landing on a page
 *     that says "you were trying to view X, please sign in"
 *     is more direct than a 302 dance.
 *
 * Why we DON'T preserve the original URL in a `?redirect=` param
 * (yet):
 *   - The 3 sign-in pages would each need to read + honor the
 *     param. /portal/login already supports it (H7b). /app/sign-in
 *     uses `callbackURL` (OAuth-style) but doesn't read `?redirect=`.
 *     /app/sp-onboard uses `?redirect=` but is invite-only.
 *   - The v1 page is "sign in then come back" — the user can
 *     just re-navigate. Adding `?redirect=` plumbing to all 3
 *     destinations is a follow-up. The v1 page is functional
 *     without it.
 *
 * Style:
 *   The page reuses the brand tokens (--ink, --border, --paper-2,
 *   --brand-2) and the .auth-shell + .auth-card classes (the same
 *   shape as /app/sign-in, /app/2fa-enroll, /app/2fa-challenge).
 *   The .auth-signin-cta is a new class for the primary action
 *   button. We inline the CSS in a <style> tag because this page
 *   is rendered before the full PAGE_CSS shell loads — the
 *   inline <style> means the page is presentable even if the
 *   rest of the bundle hasn't downloaded yet (e.g. on a slow
 *   connection, the user sees the branded card immediately).
 *
 * Status code: always 401. Even for the HTML branch — the
 * 401 status tells crawlers + monitoring this is an auth
 * failure, not a successful page render.
 */
export function renderAuthRequiredPage(opts: {
  /** Short title shown in the card + the browser tab. */
  title: string;
  /** One-line lede explaining what the user needs to do. */
  lede: string;
  /** CTA button label. */
  ctaLabel: string;
  /** CTA button URL. For /app/* this is /app/sign-in; for
   *  /portal/* this is /portal/login; for /app/sp/* this is
   *  /app/sp-onboard. */
  ctaHref: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)} — Tidy</title>
  <style>
    :root {
      --ink: #241538;
      --paper-2: #faf6ee;
      --paper-3: #c8c0b0;
      --border: rgba(36, 21, 56, 0.12);
      --brand-2: #5a2ca0;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
      color: var(--ink);
      background: var(--paper-2);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .auth-shell {
      width: 100%;
      max-width: 420px;
    }
    .auth-card {
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 32px 28px;
      box-shadow: 0 4px 16px rgba(36, 21, 56, 0.06);
    }
    .auth-card h1 {
      margin: 0 0 8px;
      font-size: 24px;
      font-weight: 600;
      color: var(--ink);
    }
    .auth-lede {
      margin: 0 0 24px;
      font-size: 15px;
      line-height: 1.5;
      color: rgba(36, 21, 56, 0.75);
    }
    .auth-signin-cta {
      display: inline-block;
      width: 100%;
      padding: 12px 16px;
      background: var(--brand-2);
      color: #fff;
      text-align: center;
      text-decoration: none;
      border-radius: 8px;
      font-size: 15px;
      font-weight: 500;
      box-sizing: border-box;
    }
    .auth-signin-cta:hover { background: #4a2484; }
    .auth-footer {
      margin-top: 16px;
      font-size: 12px;
      color: var(--paper-3);
      text-align: center;
    }
  </style>
</head>
<body>
  <div class="auth-shell">
    <div class="auth-card">
      <h1>${escapeHtml(opts.title)}</h1>
      <p class="auth-lede">${escapeHtml(opts.lede)}</p>
      <a class="auth-signin-cta" href="${escapeHtml(opts.ctaHref)}">${escapeHtml(opts.ctaLabel)}</a>
    </div>
    <div class="auth-footer">Tidy</div>
  </div>
</body>
</html>`;
}

/** The HTTP Accept header wildcard value. Centralized so the
 *  source doesn't have any backslash-escaped quotes (TypeScript
 *  parses a JSDoc/comment line with literal backticks as a
 *  template literal start, which makes the comment a parse
 *  error). */
const ACCEPT_WILDCARD = '*/*';

/** Minimal HTML escape (the same shape as the one in lib/page.ts
 *  but duplicated here so this module has no internal deps). */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Detect whether the current request wants HTML.
 *
 * The rule (in priority order):
 *   1. URL path matches an API pattern (/api/*, /app/api/*,
 *      /portal/api/*) → JSON. API endpoints are never branded
 *      pages; the 401 must be parseable JSON.
 *   2. Sec-Fetch-Dest: 'document' → HTML (modern browser full-page
 *      navigation). This is the most reliable modern signal;
 *      Chrome/Firefox/Safari all set it.
 *   3. Sec-Fetch-Dest: anything else (empty, script, image, ...)
 *      → JSON (it's a fetch() / XHR call from a JS context).
 *   4. No Sec-Fetch-Dest (older browser, curl, server-to-server):
 *      fall back to Accept-header sniffing.
 *   5. Accept includes 'text/html' (or xhtml+xml) → HTML.
 *   6. Accept includes 'application/json' → JSON.
 *   7. Accept is the wildcard (or unknown / missing):
 *      GET/HEAD → HTML (likely a browser navigation).
 *      POST/PUT/DELETE → JSON (likely a form submit from
 *      a JS context, or an API call).
 *
 * The test for the /app/api/dashboard/widgets/.../html
 * endpoint (PR 4 dashboard widget rendering) uses no
 * Sec-Fetch-Dest and no Accept header, but the URL path
 * is /app/api/... → rule 1 fires → JSON. That's the case
 * the regression test was catching.
 */
export function wantsHtml(c: {
  req: {
    method: string;
    path: string;
    header: (n: string) => string | undefined;
  };
}): boolean {
  const path = c.req.path ?? '';
  // Rule 1: API URL patterns always return JSON.
  if (
    path.startsWith('/api/') ||
    path.startsWith('/app/api/') ||
    path.startsWith('/portal/api/')
  ) {
    return false;
  }
  // Rule 2 + 3: Sec-Fetch-Dest is the modern signal.
  const secFetchDest = c.req.header('sec-fetch-dest') ?? '';
  if (secFetchDest) {
    return secFetchDest === 'document' || secFetchDest === 'iframe';
  }
  // Rule 4-7: Accept-header sniffing fallback.
  const accept = c.req.header('accept') ?? '';
  if (accept.includes('text/html') || accept.includes('application/xhtml+xml')) {
    return true;
  }
  if (accept.includes('application/json')) {
    return false;
  }
  if (accept.trim() === ACCEPT_WILDCARD || accept.trim() === '') {
    return c.req.method === 'GET' || c.req.method === 'HEAD';
  }
  // Unknown Accept value. Default to HTML for GET (safer for
  // the user), JSON for everything else.
  return c.req.method === 'GET' || c.req.method === 'HEAD';
}
