/**
 * v2 M2+ H7c.1 (2026-08-16) — /portal/* UI sub-app.
 * v2 M2+ H7c.4 (2026-08-16) — Polish pass: unread badge on
 *   the dashboard's Messages count card (countMessagesForCustomer
 *   helper from portal-messages.ts).
 *
 * Per DB-HARDEN.md §7.3 (H7c closeout, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 + RBAC.md §6 + TIER-AUDIT.md §1.2-1.5:
 *   The customer is NOT a member. /portal/* is a separate
 *   sub-app from /app/* (different chrome, different auth
 *   context, different session cookie). The customer can't
 *   reach /app/* (the better-auth session cookie isn't there)
 *   and members can't reach /portal/* (the customer session
 *   cookie isn't there).
 *
 * H7c.1 (this slice) ships 4 routes + 1 supporting endpoint:
 *   GET  /                  — alias for /portal/login
 *   GET  /login             — the email entry page. POSTs to
 *                              /api/customer/magic-link/request
 *                              (H7b, shipped). Handles the 300
 *                              multi-org response by rendering
 *                              the picker.
 *   GET  /verify?token=...  — server-side magic-link verify.
 *                              Consumes the token, sets the
 *                              session cookie, 302s to
 *                              /portal/dashboard. On 410
 *                              (expired/used) shows the
 *                              "Request a new link" page.
 *   POST /logout            — HTML-aware logout. requireCustomer;
 *                              revokes the session + clears
 *                              the cookie + 302s to /portal/login.
 *   GET  /dashboard         — minimal: customer name + org
 *                              name + 3 counts (bids / invoices
 *                              / upcoming services) + a
 *                              "Sign out" button. H7c.2
 *                              expands this to the full
 *                              bids/invoices/services/messages
 *                              surfaces.
 *
 * Why a separate file (not extending customer.ts):
 *   - The H7a + H7b slices mounted the JSON API at /api/customer/*
 *     (the sub-app is customer.ts). The HTML UI mounts at /portal/*
 *     (the sub-app is portal.ts). Two different sub-apps, two
 *     different sub-domains of the customer experience: API
 *     callers see JSON; browsers see branded HTML.
 *   - The /portal/* routes render full HTML pages; /api/customer/*
 *     returns JSON. Mixing the two in one file would mean every
 *     handler has a different shape (HTML vs JSON), and the
 *     requireCustomer middleware is per-route (the login + verify
 *     pages don't need it; the dashboard + logout do).
 *   - Mirrors the existing /api/sp + /sp pattern (the SP API
 *     is at /api/sp/*; the SP UI mounts at /app/sp/* once the
 *     H2d/e/f slices ship).
 *
 * Why the verify page does server-side consumption (not client-side fetch):
 *   - The H7b /api/customer/magic-link/verify is a JSON endpoint.
 *     Calling it from the browser via fetch() would mean the
 *     browser makes 2 requests (page load + JSON verify) and
 *     the cookie gets set on the JSON response, not the page
 *     response. That works but it's harder to test + has a
 *     bfcache gotcha (the bfcache replays the GET; the cookie
 *     may not be on the GET).
 *   - The cleaner pattern: the page handler reads `?token=...`,
 *     calls the H7b verify logic directly (via the shared
 *     helpers in portal-auth.ts), sets the cookie on the
 *     page response, 302s to /portal/dashboard. One request,
 *     one response, one cookie.
 *   - The shared helper `consumeMagicLinkAndCreateSession` is
 *     added to portal-auth.ts in H7c.1. The H7b
 *     /api/customer/magic-link/verify route is refactored to
 *     use the same helper (no behavior change; the H7b
 *     live-verify still passes). This keeps the slices
 *     consistent and the page handler thin.
 *
 * Bfcache rule (per cross-project memory 2026-08-11):
 *   Every /portal/* response sets `Cache-Control: no-store` so
 *   the bfcache doesn't replay a stale session. The browser
 *   back button works because the customer navigates between
 *   pages via real navigation (302s + form submits), not via
 *   pjax / fetch-only state. The verify page does a hard
 *   302 to /portal/dashboard on success; the dashboard
 *   back-button goes to /portal/login (which the requireCustomer
 *   middleware doesn't gate, so it just renders).
 */
import { Hono } from 'hono';
import { and, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  requireCustomer,
  revokeAndClearCustomerSession,
  type CustomerAuthContext,
  type CustomerUnauthedContext,
} from '../lib/auth-customer-middleware';
import {
  consumeMagicLinkAndCreateSession,
  writeCustomerPortalAuditLog,
  listCustomerPortalSessions,
  revokeCustomerPortalSession,
} from '../lib/portal-auth';
import { setCustomerSessionCookie } from '../lib/auth-customer-middleware';
import { turnstileSiteKey } from '../lib/auth-turnstile';
import {
  formatCents,
  formatServiceDate,
  formatMessageTime,
  listBidsForCustomer,
  getBidForCustomer,
  listInvoicesForCustomer,
  listServicesForCustomer,
  listMessagesForCustomer,
  listMessagesPage,
  markCustomerMessagesRead,
  countMessagesForCustomer,
} from '../lib/portal-messages';
import { renderPortalShell, escapeHtml } from '../lib/portal-render';
import { formatTaxRateBps } from '../lib/bid-tax';

// ============================================================================
// §1. Sub-app
// ============================================================================

/**
 * The portal sub-app. Mounted in src/index.ts at `/portal`.
 * The requireCustomer middleware is applied PER-ROUTE (not
 * at the sub-app level) because /portal/login + /portal/verify
 * are public (they're how a NEW customer authenticates — they
 * don't have a session yet).
 */
const portal = new Hono<CustomerAuthContext | CustomerUnauthedContext>();

// ============================================================================
// §2. GET / and /login — email entry page
// ============================================================================

/**
 * The customer enters their email. The page POSTs to
 * /api/customer/magic-link/request (the H7b endpoint, which
 * fires the email + writes the audit log + rate-limits).
 *
 * If the H7b endpoint returns 300 (the multi-org edge case),
 * the page renders a "pick which org" picker. Each option
 * re-requests with an `?org=<id>` query param, which the
 * H7b endpoint filters to. The customer picks one and we
 * send the link.
 *
 * The page handler doesn't call /magic-link/request
 * server-side; the form submits via fetch() in client-side
 * JS. The form's action is the H7b JSON endpoint; the JS
 * intercepts, reads the response status, and either:
 *   - 200 → show "Check your email" + hide the form
 *   - 300 → render the picker (response body has the org list)
 *   - 429 → show "Too many requests"
 *   - other → show the error message
 */
function renderLoginPage(args: { prefillEmail?: string; errorMessage?: string | null; turnstileSiteKey?: string | null }): string {
  const { prefillEmail, errorMessage, turnstileSiteKey } = args;
  const emailValue = prefillEmail ? escapeHtml(prefillEmail) : '';
  const errorBlock = errorMessage
    ? `<div class="status status-error">${escapeHtml(errorMessage)}</div>`
    : '';
  // v2 M2+ H7d.7 (2026-08-16) — Turnstile widgets. The
  // site key is passed in from the route handler. When
  // it's null (env vars unset), the widget divs are
  // hidden + the client-side gate is a no-op. The 2
  // widgets share the same site key (1 Turnstile account
  // per environment, per the H1a pattern).
  const turnstileWidget = turnstileSiteKey
    ? `<div class="cf-turnstile" data-sitekey="${escapeHtml(turnstileSiteKey)}" data-callback="onPortalTurnstileSuccess" data-error-callback="onPortalTurnstileError"></div>`
    : '';
  // A11Y-004 + A11Y-006 (Pass 14, 2026-08-22): wrap the login content
  // in <main id="main-content" tabindex="-1"> so the page has one main
  // landmark (the prior `<div class="card">` was inside <div class="page">
  // with no <main> wrapper — the .topbar + <h1> + .lede were flagged by
  // axe as `region: All page content should be contained by landmarks`).
  // tabindex="-1" so the skip-link target is focusable (matches the
  // H5.7.2 + M3.5 desktop-refinement pattern from /app pages).
  const content = `
    <main id="main-content" tabindex="-1">
    <div class="card">
      <h1>Sign in to your portal</h1>
      <p class="lede">Enter the email your operator has on file. We'll send you a sign-in link.</p>
      <form id="login-form" method="post" action="/api/customer/magic-link/request" novalidate>
        <div class="field">
          <label for="email">Email address</label>
          <input
            type="email"
            id="email"
            name="email"
            autocomplete="email"
            inputmode="email"
            required
            value="${emailValue}"
            placeholder="you@yourdomain.com"
          />
        </div>
        <button id="submit-btn" type="submit" class="cta">Send sign-in link</button>
      </form>
      <div class="turnstile-wrapper">${turnstileWidget}</div>
      <div id="status"></div>
      ${errorBlock}
      <div class="forgot-email">
        <details>
          <summary>I forgot my email</summary>
          <p>The email you sign in with is the one your operator has on file for you. Reach out to your operator directly — they can look up the email from your customer record.</p>
        </details>
      </div>
      <div class="login-divider"><span>or</span></div>
      <form id="password-form" method="post" action="/api/customer/login" novalidate>
        <div class="field">
          <label for="email-password">Email address</label>
          <input
            type="email"
            id="email-password"
            name="email"
            autocomplete="email"
            inputmode="email"
            required
            value="${emailValue}"
            placeholder="you@yourdomain.com"
          />
        </div>
        <div class="field">
          <label for="password">Password</label>
          <input
            type="password"
            id="password"
            name="password"
            autocomplete="current-password"
            required
            minlength="12"
            placeholder="At least 12 characters"
          />
        </div>
        <button id="password-submit-btn" type="submit" class="cta">Sign in with password</button>
      </form>
      <div class="turnstile-wrapper">${turnstileWidget}</div>
      <div id="password-status"></div>
    </div>
    </main>
    <script>
      (function() {
        var form = document.getElementById('login-form');
        var btn = document.getElementById('submit-btn');
        var status = document.getElementById('status');
        if (!form) return;
        // v2 M2+ H7d.7 — Turnstile gate (SHARED between
        // the magic-link + password forms). The widget's
        // success callback sets window.portalTurnstileSolved
        // to true. The CF JS bundle is loaded once (at
        // the bottom of the page; both forms share the
        // same widgets). When turnstileSiteKey is unset
        // (no env var), the widget divs are empty +
        // window.portalTurnstileSolved is initialized to
        // true (the gate is a no-op).
        window.portalTurnstileSiteKey = ${turnstileSiteKey ? 'true' : 'false'};
        window.portalTurnstileSolved = ${turnstileSiteKey ? 'false' : 'true'};
        // The callback is global (CF's contract); both
        // widgets use the same callback. The success
        // callback sets the shared state to true.
        window.onPortalTurnstileSuccess = function () {
          window.portalTurnstileSolved = true;
        };
        window.onPortalTurnstileError = function () {
          window.portalTurnstileSolved = false;
        };
        form.addEventListener('submit', function(e) {
          e.preventDefault();
          btn.disabled = true;
          btn.textContent = 'Sending link…';
          status.innerHTML = '<div class="status status-info">Sending you a sign-in link.</div>';
          var email = document.getElementById('email').value.trim().toLowerCase();
          if (!email) {
            btn.disabled = false;
            btn.textContent = 'Send sign-in link';
            status.innerHTML = '<div class="status status-error">Please enter your email.</div>';
            return;
          }
          // v2 M2+ H7d.7 — Turnstile gate. When the
          // widget is configured (env var set), block
          // the submit until the widget has solved.
          if (window.portalTurnstileSiteKey && !window.portalTurnstileSolved) {
            btn.disabled = false;
            btn.textContent = 'Send sign-in link';
            status.innerHTML = '<div class="status status-error">Please complete the bot check first.</div>';
            return;
          }
          var tsValue = window.portalTurnstileSiteKey
            ? (document.querySelector('.cf-turnstile input[name="cf-turnstile-response"]') || {}).value
            : null;
          fetch(form.action, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: email, 'cf-turnstile-response': tsValue })
          }).then(function(r) {
            return r.json().then(function(body) { return { ok: r.ok, status: r.status, body: body }; });
          }).then(function(res) {
            if (res.status === 200) {
              // 2026-08-18 15:36 EDT — fix: use DOM construction
              // (textContent + createElement) instead of innerHTML
              // for the status messages. Even though the server
              // output is trusted, the previous code was inserting
              // the response body's message field via
              // insertAdjacentHTML, which would render any HTML in
              // the server error message. textContent is safe and
              // the user explicitly asked for "no JSON/HTML/CSS
              // visible on the multiple sign-in pages" on
              // 2026-08-18 15:11 EDT.
              status.replaceChildren();
              var successDiv = document.createElement('div');
              successDiv.className = 'status status-success';
              successDiv.textContent = 'Check your email — your sign-in link is on its way. The link expires in 15 minutes.';
              status.appendChild(successDiv);
              form.style.display = 'none';
              btn.textContent = 'Sent';
            } else if (res.status === 300 && res.body && res.body.orgs) {
              // Multi-org picker. Build via DOM construction
              // (textContent) instead of innerHTML so the org names
              // + ids from the server response can't be interpreted
              // as HTML.
              var orgs = res.body.orgs;
              status.replaceChildren();
              var infoDiv = document.createElement('div');
              infoDiv.className = 'status status-info';
              infoDiv.textContent = 'This email is on file with ' + orgs.length + ' operators. Pick the one you want to sign in to:';
              status.appendChild(infoDiv);
              var ul = document.createElement('ul');
              ul.className = 'picker';
              for (var i = 0; i < orgs.length; i++) {
                var li = document.createElement('li');
                var pf = document.createElement('form');
                pf.method = 'post';
                pf.action = '/api/customer/magic-link/request';
                pf.setAttribute('data-org', orgs[i].id);
                var button = document.createElement('button');
                button.type = 'submit';
                var strong = document.createElement('strong');
                strong.textContent = orgs[i].name;
                var span = document.createElement('span');
                span.textContent = 'Send a sign-in link to ' + email;
                button.appendChild(strong);
                button.appendChild(span);
                pf.appendChild(button);
                li.appendChild(pf);
                ul.appendChild(li);
              }
              status.appendChild(ul);
              form.style.display = 'none';
              // The picker forms are now wired below. The btns.length
              // loop is no longer needed (the strong/span are populated
              // in the DOM construction above).
              // Wire the picker forms.
              var pickerForms = status.querySelectorAll('form');
              pickerForms.forEach(function(pf) {
                pf.addEventListener('submit', function(ev) {
                  ev.preventDefault();
                  var orgId = pf.getAttribute('data-org');
                  pf.querySelector('button').disabled = true;
                  pf.querySelector('button').textContent = 'Sending…';
                  fetch('/api/customer/magic-link/request', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: email, orgId: orgId })
                  }).then(function(r2) {
                    return r2.json().then(function(b2) { return { ok: r2.ok, status: r2.status, body: b2 }; });
                  }).then(function(res2) {
                    if (res2.status === 200) {
                      // Use DOM construction (textContent) — see the
                      // 2026-08-18 15:36 EDT note above.
                      var successDiv2 = document.createElement('div');
                      successDiv2.className = 'status status-success';
                      successDiv2.textContent = 'Check your email — your sign-in link is on its way.';
                      status.appendChild(successDiv2);
                    } else {
                      pf.querySelector('button').disabled = false;
                      // Rebuild the button's strong/span structure
                      // via createElement (NOT innerHTML — see the
                      // 2026-08-18 15:36 EDT note above). The
                      // "Sending…" textContent above replaced the
                      // children, so the strong/span are gone.
                      var btn = pf.querySelector('button');
                      btn.replaceChildren();
                      var btnStrong = document.createElement('strong');
                      btnStrong.textContent = orgs[Array.prototype.indexOf.call(pickerForms, pf)].name;
                      var btnSpan = document.createElement('span');
                      btnSpan.textContent = 'Try again';
                      btn.appendChild(btnStrong);
                      btn.appendChild(btnSpan);
                      var msg = (res2.body && (res2.body.message || res2.body.error)) || 'Could not send. Please try again.';
                      // textContent is safe — even if the server
                      // returns HTML in the error message, it's
                      // rendered as text, not interpreted.
                      var errorDiv = document.createElement('div');
                      errorDiv.className = 'status status-error';
                      errorDiv.textContent = msg;
                      status.appendChild(errorDiv);
                    }
                  }).catch(function() {
                    pf.querySelector('button').disabled = false;
                    pf.querySelector('button').textContent = 'Try again';
                    status.insertAdjacentHTML('beforeend', '<div class="status status-error">Network error. Please try again.</div>');
                  });
                });
              });
            } else if (res.status === 429) {
              btn.disabled = false;
              btn.textContent = 'Send sign-in link';
              var retryMs = (res.body && res.body.retryAfterMs) || 60000;
              var retryMin = Math.max(1, Math.ceil(retryMs / 60000));
              status.innerHTML = '<div class="status status-error">Too many requests. Try again in ' + retryMin + ' minute' + (retryMin === 1 ? '' : 's') + '.</div>';
            } else {
              btn.disabled = false;
              btn.textContent = 'Send sign-in link';
              var msg2 = (res.body && (res.body.message || res.body.error)) || 'Could not send. Please try again.';
              status.innerHTML = '<div class="status status-error">' + msg2 + '</div>';
            }
          }).catch(function() {
            btn.disabled = false;
            btn.textContent = 'Send sign-in link';
            status.innerHTML = '<div class="status status-error">Network error. Please try again.</div>';
          });
        });
      })();
    </script>
    <script>
      // v2 M2+ H7d.5 (2026-08-16) — Password sign-in handler.
      // The password form posts to /api/customer/login
      // (the H7b JSON endpoint). On success the endpoint
      // sets the tidy_customer_session cookie + returns
      // 200 {ok, customer, expiresAt}; the client navigates
      // to /portal/dashboard. On 429 account_locked the
      // response includes retryAfterMs — the page shows
      // "Your account is temporarily locked. Try again in
      // N minutes." with a count-down. On 401 no_password
      // the page suggests the magic-link flow. On 401
      // invalid_credentials the page shows a generic
      // "Invalid email or password."
      (function () {
        var form = document.getElementById('password-form');
        var emailInput = document.getElementById('email-password');
        var pwInput = document.getElementById('password');
        var btn = document.getElementById('password-submit-btn');
        var status = document.getElementById('password-status');
        if (!form || !emailInput || !pwInput || !btn || !status) return;
        // Keep the email field in sync with the magic-link
        // form's email field (so the user types once).
        var mlEmail = document.getElementById('email');
        if (mlEmail) {
          mlEmail.addEventListener('input', function () {
            if (document.activeElement !== emailInput) {
              emailInput.value = mlEmail.value;
            }
          });
          emailInput.addEventListener('input', function () {
            if (document.activeElement !== mlEmail) {
              mlEmail.value = emailInput.value;
            }
          });
        }
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          btn.disabled = true;
          btn.textContent = 'Signing in…';
          status.innerHTML = '';
          var email = emailInput.value.trim().toLowerCase();
          var password = pwInput.value;
          if (!email || !password) {
            btn.disabled = false;
            btn.textContent = 'Sign in with password';
            status.innerHTML = '<div class="status status-error">Enter your email and password.</div>';
            return;
          }
          // v2 M2+ H7d.7 — Turnstile gate. The widget
          // is shared between the magic-link + password
          // forms. Read the same hidden field the magic-
          // link form reads. When the env var is unset,
          // the gate is a no-op.
          var tsValue = (document.querySelector('.cf-turnstile input[name="cf-turnstile-response"]') || {}).value || null;
          if (window.portalTurnstileSiteKey && !window.portalTurnstileSolved) {
            btn.disabled = false;
            btn.textContent = 'Sign in with password';
            status.innerHTML = '<div class="status status-error">Please complete the bot check first.</div>';
            return;
          }
          fetch('/api/customer/login', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: email, password: password, 'cf-turnstile-response': tsValue })
          }).then(function (r) {
            return r.json().then(function (body) { return { ok: r.ok, status: r.status, body: body }; });
          }).then(function (res) {
            if (res.ok) {
              // Success — the cookie was set on the
              // response. Navigate to /portal/dashboard.
              // bfcache-bust per the cross-project memory.
              window.location.href = '/portal/dashboard?b=' + Date.now();
              return;
            }
            btn.disabled = false;
            btn.textContent = 'Sign in with password';
            if (res.status === 429 && res.body && res.body.error === 'account_locked') {
              // v2 M2+ H7d.5 — Account locked UX. The
              // retryAfterMs is the time until the lock
              // expires; show a friendly "Try again in N
              // minutes" message.
              var retryMs = (res.body && res.body.retryAfterMs) || 15 * 60 * 1000;
              var retryMin = Math.max(1, Math.ceil(retryMs / 60000));
              status.innerHTML = '<div class="status status-error">Your account is temporarily locked because of too many failed sign-in attempts. Try again in ' + retryMin + ' minute' + (retryMin === 1 ? '' : 's') + '.</div>';
            } else if (res.status === 401 && res.body && res.body.error === 'no_password') {
              // No password is set for this account —
              // suggest the magic-link flow.
              status.innerHTML = '<div class="status status-info">No password is set for this account. Use the magic-link sign-in above to sign in.</div>';
            } else {
              var msg = (res.body && (res.body.message || res.body.error)) || 'Could not sign in. Please try again.';
              status.innerHTML = '<div class="status status-error">' + msg + '</div>';
            }
          }).catch(function () {
            btn.disabled = false;
            btn.textContent = 'Sign in with password';
            status.innerHTML = '<div class="status status-error">Network error. Please try again.</div>';
          });
        });
      })();
    </script>
  `;
  return renderPortalShell({ title: 'Sign in', orgName: null, content, turnstileSiteKey });
}

portal.get('/', (c) => {
  // GET /portal — redirect to /portal/login. The /portal/login
  // route is the canonical entry; /portal is the bare-URL
  // landing for "go to my portal" links from email footers.
  return c.redirect('/portal/login', 302);
});

portal.get('/login', (c) => {
  return c.html(renderLoginPage({ turnstileSiteKey: turnstileSiteKey(c.env) }), 200, { 'Cache-Control': 'no-store' });
});

// ============================================================================
// §3. GET /verify?token=... — magic-link click target
// ============================================================================

/**
 * The customer clicks the magic-link in their email. The URL
 * is `${baseUrl}/portal/verify?token=${token}` (per the
 * /api/customer/magic-link/request response, see customer.ts).
 *
 * Server-side: read the token, call the shared
 * consumeMagicLinkAndCreateSession helper, set the cookie,
 * 302 to /portal/dashboard.
 *
 * Failure cases (the helper returns ok:false):
 *   - expired token (15 min passed) → "This link has expired.
 *     Request a new one." with a button back to /portal/login.
 *   - already-used token (single-use; the row was DELETEd on
 *     first verify) → "This link has already been used."
 *   - portalAccessEnabled flipped to 0 between the email
 *     send and the click → "Portal access has been disabled.
 *     Contact your operator."
 *
 * The verify page never throws; every failure path renders
 * a friendly page. The token + the error reason go in the
 * audit log (if the customer_id is resolvable from the
 * invite row before DELETE).
 */
async function renderVerifyResult(args: {
  c: any;
  outcome: 'success' | 'expired' | 'used' | 'disabled' | 'unknown';
  redirectTo?: string;
}): Promise<Response> {
  const { c, outcome, redirectTo } = args;
  if (outcome === 'success' && redirectTo) {
    // v2 M2+ H7d.8 hotfix (2026-08-16) — Use Hono's
    // c.redirect() (not new Response()) so the
    // context's set-cookie headers (added by
    // setCustomerSessionCookie just before this call)
    // are included in the 302 response. A raw
    // `new Response(null, { status: 302, headers: ... })`
    // drops the context's cookies — that's the bug
    // the live-verify caught (the cookie was created
    // in the DB but never made it to the browser).
    return c.redirect(redirectTo, 302);
  }
  let title = 'Sign-in link problem';
  let body = 'This sign-in link is no longer valid. Request a new one and try again.';
  let ctaLabel = 'Send me a new link';
  const ctaHref = '/portal/login';
  if (outcome === 'expired') {
    title = 'Link expired';
    body = 'This sign-in link has expired. Sign-in links are good for 15 minutes — request a new one and use it right away.';
  } else if (outcome === 'used') {
    title = 'Link already used';
    body = "This sign-in link has already been used. Sign-in links are single-use — request a new one if you need to sign in again.";
  } else if (outcome === 'disabled') {
    title = 'Portal access disabled';
    body = 'Your operator has disabled portal access for this account. Reach out to them directly to get it turned back on.';
    ctaLabel = 'Back to sign-in';
  }
  const content = `
    <div class="card">
      <h1>${escapeHtml(title)}</h1>
      <p class="lede">${escapeHtml(body)}</p>
      <a class="cta" href="${escapeHtml(ctaHref)}">${escapeHtml(ctaLabel)}</a>
    </div>
  `;
  return new Response(renderPortalShell({ title, orgName: null, content }), {
    status: 410,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

portal.get('/verify', async (c) => {
  const db = getDb(c.env.DB);
  const token = c.req.query('token') ?? '';
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  if (!token) {
    return renderVerifyResult({ c, outcome: 'unknown' });
  }

  const result = await consumeMagicLinkAndCreateSession(db, { token, ip, userAgent });

  if (result.ok) {
    // v2 M2+ H7d.8 hotfix (2026-08-16) — Set the
    // session cookie on the redirect response. The
    // helper created the session row in the DB; without
    // the cookie the customer can't authenticate on
    // /portal/dashboard. The H7b JSON
    // /api/customer/magic-link/verify route does the
    // same call; the /portal/verify page route was
    // missing it.
    setCustomerSessionCookie(c, result.session.token, result.session.expiresAt);
    return renderVerifyResult({
      c,
      outcome: 'success',
      redirectTo: '/portal/dashboard',
    });
  }
  return renderVerifyResult({ c, outcome: result.reason });
});

// ============================================================================
// §4. GET /dashboard — minimal customer home
// ============================================================================

/**
 * The customer's home page. H7c.1 ships a minimal surface:
 *   - Customer name + org name
 *   - 3 counts: bids, invoices, upcoming services
 *   - A "Sign out" form (POSTs to /portal/logout)
 *
 * The full data surfaces (bids list, invoices list, services
 * list, messages thread) land in H7c.2. The H7c.1 dashboard
 * is the "you're signed in" confirmation + the sign-out
 * affordance + the entry point to the deeper data (which
 * the H7c.2 routes add as /portal/bids, /portal/invoices,
 * /portal/services, /portal/messages).
 *
 * The dashboard fires a 'dashboard_viewed' audit log row
 * (new action, follows the H7a "actions are added as new
 * features ship" pattern from the migration 0049 doc).
 */
portal.get('/dashboard', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Look up the org's display name (1 query). The customer's
  //    portal is for this org; the name shows in the topbar +
  //    the welcome line.
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  // 2. The 4 counts. Each is a COUNT(*) — bids + invoices +
  //    messages are direct (customerId column on the row);
  //    services require a JOIN through buildings (scheduleEntries
  //    has buildingId, not customerId; buildings has
  //    customerId). The JOIN is cheap (both FKs are indexed).
  //    - Bids: all bids for this customer (any status).
  //    - Invoices: all invoices for this customer (any status).
  //    - Upcoming services: schedule_entries JOIN buildings
  //      where startAt >= now AND buildings.customerId =
  //      customerId. The org admin's "Schedule" tab is the
  //      source of these.
  //    - Messages: total messages in the customer's thread
  //      (any direction). H7c.2c adds the 4th card.
  const now = Date.now();
  const [bidsCountRow, invoicesCountRow, servicesCountRow, messagesSummary] = await Promise.all([
    /* @allow-raw — portal auth context (customer, not org); scoped by customerId */
    db
      .select({ c: sql<number>`count(*)` })
      .from(schema.bids)
      .where(eq(schema.bids.customerId, customer.customerId)),
    /* @allow-raw — portal auth context (customer, not org); scoped by customerId */
    db
      .select({ c: sql<number>`count(*)` })
      .from(schema.invoices)
      .where(eq(schema.invoices.customerId, customer.customerId)),
    /* @allow-raw — portal auth context (customer, not org); scoped via buildings.orgId */
    db
      .select({ c: sql<number>`count(*)` })
      .from(schema.scheduleEntries)
      .innerJoin(
        schema.buildings,
        eq(schema.scheduleEntries.buildingId, schema.buildings.id)
      )
      .where(
        and(
          eq(schema.buildings.customerId, customer.customerId),
          gte(schema.scheduleEntries.startAt, new Date(now))
        )
      ),
    countMessagesForCustomer(db, customer.customerId),
  ]);
  const bidsCount = Number(bidsCountRow[0]?.c ?? 0);
  const invoicesCount = Number(invoicesCountRow[0]?.c ?? 0);
  const servicesCount = Number(servicesCountRow[0]?.c ?? 0);
  const messagesCount = messagesSummary.total;
  const messagesUnreadCount = messagesSummary.unread;

  // 3. Audit log: 'dashboard_viewed'. H7c.2 adds the per-page
  //    audit actions (bid_viewed, invoice_viewed,
  //    service_viewed, message_viewed). H7c.4 adds
  //    messagesUnreadCount (the unread badge count).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'dashboard_viewed',
    metadata: {
      ip,
      userAgent,
      bidsCount,
      invoicesCount,
      servicesCount,
      messagesCount,
      messagesUnreadCount,
    },
  });

  // 4. Render. The H7c.2 count cards are clickable links
  //    to /portal/bids + /portal/invoices + /portal/services
  //    + /portal/messages. The .count <a> wrapper turns each
  //    card into a real link (preserves the visual + adds
  //    the hover state). H7c.4 adds the unread badge on
  //    the Messages card (only renders when unread > 0).
  const displayName = customer.contactName || customer.name;
  const safeName = escapeHtml(displayName);
  const safeOrg = escapeHtml(orgName);
  const unreadBadgeHtml = messagesUnreadCount > 0
    ? `<span class="unread-badge" aria-label="${messagesUnreadCount} unread message${messagesUnreadCount === 1 ? '' : 's'}">${messagesUnreadCount}</span>`
    : '';
  const content = `
    <div class="card">
      <h1>Welcome back, ${safeName}.</h1>
      <p class="lede">Here's a quick look at your ${safeOrg} portal.</p>
      <div class="counts">
        <a class="count count-link" href="/portal/bids">
          <span class="count-num">${bidsCount}</span>
          <span class="count-label">Bids</span>
        </a>
        <a class="count count-link" href="/portal/invoices">
          <span class="count-num">${invoicesCount}</span>
          <span class="count-label">Invoices</span>
        </a>
        <a class="count count-link" href="/portal/services">
          <span class="count-num">${servicesCount}</span>
          <span class="count-label">Upcoming visits</span>
        </a>
        <a class="count count-link" href="/portal/messages">
          <span class="count-num">${messagesCount}</span>
          <span class="count-label">Messages</span>
          ${unreadBadgeHtml}
        </a>
      </div>
      <div class="dashboard-actions">
        <a class="dashboard-action" href="/portal/settings">Settings</a>
        <form class="dashboard-action-form" method="post" action="/portal/logout">
          <button type="submit" class="dashboard-action dashboard-action-danger">Sign out</button>
        </form>
      </div>
    </div>
  `;
  return c.html(
    renderPortalShell({ title: 'Dashboard', orgName, content }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §5. POST /logout — HTML-aware logout
// ============================================================================

/**
 * The "Sign out" form on the dashboard POSTs here. The H7b
 * /api/customer/logout endpoint is a JSON endpoint; this
 * /portal/logout endpoint is its HTML-aware mirror. Same
 * effect (revoke the session, clear the cookie), but
 * returns a 302 to /portal/login instead of JSON.
 *
 * The form is the same pattern as the better-auth sign-out
 * form on /app — a real submit (not a fetch) so the cookie
 * is cleared by the redirect, and the bfcache doesn't
 * replay the dashboard after sign-out.
 */
portal.post('/logout', requireCustomer, async (c) => {
  await revokeAndClearCustomerSession(c);
  return c.redirect('/portal/login', 302);
});

// ============================================================================
// §6. GET /bids — the customer's bid history (H7c.2b)
// ============================================================================

/**
 * The customer's bid history. Read-only — the customer
 * can't create bids (the operator does that). The page
 * shows every bid the customer has been on (any status),
 * newest first, capped at 100. Each row shows the bid
 * title + status pill + total + date.
 *
 * The page load fires a 'bid_viewed' audit log row (new
 * action; follows the H7a "actions are added per feature"
 * pattern). The audit fires per page load, not per row —
 * the customer's "viewing the bids list" is the event.
 */
portal.get('/bids', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // 1. Look up the org name for the topbar.
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  // 2. The bid list (capped at 100, newest first).
  const bids = await listBidsForCustomer(db, customer.customerId);

  // 3. Audit log: 'bid_viewed' (the page load).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'bid_viewed',
    metadata: { ip, userAgent, count: bids.length },
  });

  // 4. Render. The bid list is a list of cards (the same
  // .card primitive from the dashboard). Each card shows
  // title + status pill + total + date. v2 M2+ H7d.9
  // (2026-08-16) — each row now links to /portal/bids/:id
  // (the per-bid detail page), with the title being the
  // primary link and a small "View" link on the right
  // for keyboard / a11y users. The H7c.4 "polish pass
  // may add a per-bid detail popup" comment is resolved.
  let bidsContent: string;
  if (bids.length === 0) {
    bidsContent = `
      <div class="card">
        <h1>Your bids</h1>
        <p class="lede">No bids yet. When your operator sends you a proposal, it'll show up here.</p>
        <a class="cta" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  } else {
    const rows = bids.map((b) => {
      const date = new Date(b.createdAt);
      const dateStr = `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
      return `
        <li class="list-row">
          <div class="list-row-main">
            <div class="list-row-title">
              <a class="list-row-link" href="/portal/bids/${escapeHtml(b.id)}">${escapeHtml(b.title)}</a>
            </div>
            <div class="list-row-meta">
              <span class="status-pill status-${escapeHtml(b.status)}">${escapeHtml(b.status)}</span>
              <span>${dateStr}</span>
              <a class="list-row-view" href="/portal/bids/${escapeHtml(b.id)}" aria-label="View bid: ${escapeHtml(b.title)}">View →</a>
            </div>
          </div>
          <div class="list-row-amount">${escapeHtml(formatCents(b.totalCents))}</div>
        </li>
      `;
    }).join('');
    bidsContent = `
      <div class="card">
        <h1>Your bids</h1>
        <p class="lede">Every proposal ${escapeHtml(orgName)} has sent you, newest first.</p>
        <ul class="list">${rows}</ul>
        <a class="secondary" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  }
  return c.html(
    renderPortalShell({ title: 'Bids', orgName, content: bidsContent }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §6b. GET /bids/:id — the customer's per-bid detail page (H7d.9)
// ============================================================================

/**
 * v2 M2+ H7d.9 (2026-08-16) — Per-bid detail page for the
 * customer. Resolves the H7c.4 deferred "polish pass may
 * add a per-bid detail popup" comment. The page shows the
 * bid's title, status, total, sent date, line items, notes,
 * and a "Download PDF" link (when the bid has a rendered
 * PDF in R2).
 *
 * The bid is scoped to the customer (the customerId
 * filter is the auth boundary; a bid that doesn't belong
 * to this customer returns null → 404). The page is
 * dedicated (not a modal) — a modal would require
 * client-side JS + a state machine; a dedicated page
 * works without JS + is mobile-friendly + is shareable
 * via URL.
 *
 * The id is loosely matched (any non-empty single
 * segment). The customerId filter inside
 * getBidForCustomer is the real auth boundary — a bid
 * that doesn't belong to this customer returns null →
 * 404. The 32-char hex pattern that the operator-side
 * /app/bids/:id uses is too strict for the customer
 * portal (test data + imported data may not be
 * 32-char hex; the handler's customerId check is the
 * security boundary, not the path pattern). v2 M2+
 * H7d.9 hotfix (2026-08-16) — loosened the pattern
 * after the live-verify caught a 404 for a non-hex
 * test bid id.
 */
portal.get('/bids/:id', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const bidId = c.req.param('id');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  const bid = await getBidForCustomer(db, customer.customerId, bidId);
  if (!bid) {
    // 404 — the bid doesn't exist OR it doesn't belong
    // to this customer. Never tell a customer "this bid
    // exists but isn't yours."
    return c.html(
      renderPortalShell({
        title: 'Bid not found',
        orgName,
        content: `
          <div class="card">
            <h1>Bid not found</h1>
            <p class="lede">This bid doesn't exist or isn't available on your portal. If you expected to see it, contact ${escapeHtml(orgName)}.</p>
            <a class="cta" href="/portal/bids">Back to bids</a>
          </div>
        `,
      }),
      404,
      { 'Cache-Control': 'no-store' }
    );
  }

  // Audit log: 'bid_detail_viewed' (new action — distinct
  // from 'bid_viewed' which is the list page). The
  // detail view is a higher-intent action (the customer
  // is engaging with the specific bid), so a separate
  // audit row makes the funnel analysis cleaner.
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'bid_detail_viewed',
    metadata: { ip, userAgent, bidId, lineItemCount: bid.lineItems.length },
  });

  const date = new Date(bid.createdAt);
  const dateStr = `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
  const sentStr = bid.sentAt
    ? `Sent ${new Date(bid.sentAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
    : '';
  // Line items. Each row: description + (sqft / hours if present) +
  // total. The "scope" sub-line is a small muted text under the
  // description (e.g. "1,200 sqft · 4.0 hrs" or "2.5 hrs").
  const lineItemsHtml = bid.lineItems.length === 0
    ? '<p class="lede">No line items on this bid.</p>'
    : `<ul class="bid-detail-lines">${bid.lineItems.map((li) => {
        const scopeParts: string[] = [];
        if (li.sqft > 0) scopeParts.push(`${li.sqft.toLocaleString('en-US')} sqft`);
        if (li.hoursX100 > 0) {
          const hrs = (li.hoursX100 / 100).toFixed(1);
          scopeParts.push(`${hrs} hrs`);
        }
        const scopeStr = scopeParts.length > 0
          ? `<div class="bid-detail-line-scope">${scopeParts.map(escapeHtml).join(' · ')}</div>`
          : '';
        return `
          <li class="bid-detail-line">
            <div class="bid-detail-line-main">
              <div class="bid-detail-line-name">${escapeHtml(li.description)}</div>
              ${scopeStr}
            </div>
            <div class="bid-detail-line-amount">${escapeHtml(formatCents(li.totalCents))}</div>
          </li>
        `;
      }).join('')}</ul>`;

  // PDF link: only when the bid has a rendered PDF in R2.
  // The link goes to /portal/bids/:id/pdf (the H7d.9
  // PDF-serve route) which authenticates + checks the
  // bid belongs to the customer + streams the PDF from
  // R2. No "Download PDF" link when pdfR2Key is null
  // (the bid was created but never had a PDF generated —
  // shouldn't happen in practice but guard against it).
  const pdfLink = bid.pdfR2Key
    ? `<a class="bid-detail-pdf" href="/portal/bids/${escapeHtml(bid.id)}/pdf" target="_blank" rel="noopener">Download PDF →</a>`
    : '';

  // Notes: only show if present. The notes field is the
  // operator's free-text on the bid; the customer may
  // have not seen this context before (it's typically
  // a "scope discussion" or "follow-up" note from the
  // operator).
  const notesHtml = bid.notes
    ? `<div class="bid-detail-notes"><h2>Notes</h2><p>${escapeHtml(bid.notes).replace(/\n/g, '<br>')}</p></div>`
    : '';

  const content = `
    <div class="card">
      <a class="bid-detail-back" href="/portal/bids">← All bids</a>
      <h1>${escapeHtml(bid.title)}</h1>
      <div class="bid-detail-meta">
        <span class="status-pill status-${escapeHtml(bid.status)}">${escapeHtml(bid.status)}</span>
        <span>${dateStr}</span>
        ${sentStr ? `<span>· ${escapeHtml(sentStr)}</span>` : ''}
      </div>
      <h2 class="bid-detail-section-title">Scope</h2>
      ${lineItemsHtml}
      <div class="bid-detail-totals">
        ${
          // H7d.10 (2026-08-16) — show the subtotal + tax + total
          // breakdown when the bid carries a tax. Historical bids
          // (taxCents=0) render without the rows, same as before.
          bid.taxCents > 0
            ? `<div class="bid-detail-total-row"><span>Subtotal</span><span>${escapeHtml(formatCents(bid.subtotalCents))}</span></div>
               <div class="bid-detail-total-row"><span>Tax (${escapeHtml(formatTaxRateBps(bid.taxRateBps))})</span><span>${escapeHtml(formatCents(bid.taxCents))}</span></div>`
            : ''
        }
        <div class="bid-detail-total-row bid-detail-total-grand"><span>Total</span><span>${escapeHtml(formatCents(bid.totalCents))}</span></div>
      </div>
      ${notesHtml}
      ${pdfLink}
    </div>
  `;
  return c.html(
    renderPortalShell({ title: bid.title, orgName, content }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §6c. GET /portal/bids/:id/pdf — PDF download (H7d.9)
// ============================================================================
//
// Mounted on the portal sub-app at /portal/bids/:id/pdf
// (the portal sub-app is mounted at /portal/* in index.ts).
// The route streams the PDF binary from R2 after the
// customer auth + ownership check. The customer opens the
// URL directly from /portal/bids/:id (a "Download PDF →"
// link with target="_blank"), so the browser either
// renders the PDF inline (the Content-Disposition is
// `inline`) or downloads it (when the user clicks the
// browser's save button).
//
// Reuses the same pattern as the operator-side /share/:token/pdf
// (app/src/routes/share.ts:140): the R2 object is returned
// directly as a streaming Response (no buffering). The
// customerId filter is the auth boundary — the customer
// can only fetch PDFs for their own bids.

portal.get('/bids/:id/pdf', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const bidId = c.req.param('id');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  // Look up the bid, scoped to the customer.
  const bid = await getBidForCustomer(db, customer.customerId, bidId);
  if (!bid) {
    return c.json(
      { error: 'not_found', message: 'Bid not found.' },
      404
    );
  }
  if (!bid.pdfR2Key) {
    return c.json(
      { error: 'pdf_missing', message: 'No PDF is available for this bid yet.' },
      404
    );
  }

  // Audit log: 'bid_pdf_downloaded' (new action). The
  // download is a higher-intent engagement signal than
  // the detail view, so it gets its own audit row.
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'bid_pdf_downloaded',
    metadata: { ip, userAgent, bidId },
  });

  // Stream the PDF from R2.
  const r2 = c.env.TIDY_ASSETS;
  if (!r2) {
    return c.json({ error: 'storage_unavailable' }, 503);
  }
  const obj = await r2.get(bid.pdfR2Key);
  if (!obj) {
    return c.json(
      { error: 'pdf_missing', message: 'The PDF is no longer available.' },
      500
    );
  }
  const filenameSafe = bid.title.replace(/[^a-zA-Z0-9-_. ]/g, '_').slice(0, 80);
  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType ?? 'application/pdf');
  if (obj.size !== null) headers.set('Content-Length', String(obj.size));
  headers.set('Content-Disposition', `inline; filename="tidy-proposal-${filenameSafe}.pdf"`);
  // Short cache (30s) — the customer may re-open the page
  // and the browser will refetch the PDF; longer would
  // // risk staleness if the operator regenerates the PDF.
  headers.set('Cache-Control', 'private, max-age=30');
  return new Response(obj.body, { headers });
});

// ============================================================================
// §7. GET /invoices — the customer's invoice list (H7c.2b)
// ============================================================================

/**
 * The customer's invoice list. Read-only — the customer
 * can see the invoice + the "Pay" link (which goes to
 * Stripe's payment link), but can't pay in-place. The
 * page shows every invoice (any status), newest first,
 * capped at 100.
 *
 * The 'invoice_viewed' audit log action fires on page
 * load. (The H7c.2c polish may add a "Mark as paid"
 * webhook for when the customer pays via the Stripe link;
 * that's a future integration.)
 */
portal.get('/invoices', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  const invoices = await listInvoicesForCustomer(db, customer.customerId);

  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'invoice_viewed',
    metadata: { ip, userAgent, count: invoices.length },
  });

  let invoicesContent: string;
  if (invoices.length === 0) {
    invoicesContent = `
      <div class="card">
        <h1>Your invoices</h1>
        <p class="lede">No invoices yet. When ${escapeHtml(orgName)} sends you an invoice, it'll show up here.</p>
        <a class="cta" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  } else {
    const rows = invoices.map((inv) => {
      const dueStr = inv.dueDate
        ? `Due ${new Date(inv.dueDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
        : '';
      // The Pay button is shown for unpaid, non-void invoices.
      // The link goes to /pay/:id — the public, unauthenticated
      // payment page. The invoice id is the unguessable token;
      // the customer doesn't need to be signed in to the portal
      // to pay (the operator may have sent the pay link via
      // email/SMS too). The button is a primary pill that
      // stands out from the row but doesn't compete with the
      // status pill. v2 M2+ H7d.9 (2026-08-16) — polish pass
      // before H2 revisit; per CUSTOMER-PORTAL.md Phase 3
      // ("invoices have a Pay button that hits Stripe's
      // payment link").
      const isPayable = inv.status !== 'paid' && inv.status !== 'void';
      const payLink = isPayable
        ? `<a class="row-pay" href="/pay/${escapeHtml(inv.id)}" rel="noopener">Pay ${escapeHtml(formatCents(inv.totalCents))}</a>`
        : '';
      return `
        <li class="list-row">
          <div class="list-row-main">
            <div class="list-row-title">Invoice ${escapeHtml(inv.invoiceNumber)}</div>
            <div class="list-row-meta">
              <span class="status-pill status-${escapeHtml(inv.status)}">${escapeHtml(inv.status)}</span>
              ${dueStr ? `<span>${escapeHtml(dueStr)}</span>` : ''}
            </div>
          </div>
          <div class="list-row-amount">${escapeHtml(formatCents(inv.totalCents))}</div>
          ${payLink}
        </li>
      `;
    }).join('');
    invoicesContent = `
      <div class="card">
        <h1>Your invoices</h1>
        <p class="lede">Every invoice ${escapeHtml(orgName)} has sent you, newest first.</p>
        <ul class="list">${rows}</ul>
        <a class="secondary" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  }
  return c.html(
    renderPortalShell({ title: 'Invoices', orgName, content: invoicesContent }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §8. GET /services — the customer's upcoming service schedule (H7c.2b)
// ============================================================================

/**
 * The customer's upcoming service schedule. Read-only —
 * the operator schedules jobs; the customer sees them.
 * Filters to startAt >= now; soonest first; capped at 50.
 * Each row shows the building name + the formatted date +
 * the status pill.
 *
 * The 'service_viewed' audit log action fires on page
 * load.
 */
portal.get('/services', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  const services = await listServicesForCustomer(db, customer.customerId);

  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'service_viewed',
    metadata: { ip, userAgent, count: services.length },
  });

  let servicesContent: string;
  if (services.length === 0) {
    servicesContent = `
      <div class="card">
        <h1>Upcoming visits</h1>
        <p class="lede">No upcoming visits scheduled. When ${escapeHtml(orgName)} adds a visit to your schedule, it'll show up here.</p>
        <a class="cta" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  } else {
    const rows = services.map((s) => `
      <li class="list-row">
        <div class="list-row-main">
          <div class="list-row-title">${escapeHtml(s.buildingName ?? 'Visit')}</div>
          <div class="list-row-meta">
            <span>${escapeHtml(formatServiceDate(s.startAt))}</span>
            <span class="status-pill status-${escapeHtml(s.status)}">${escapeHtml(s.status)}</span>
          </div>
        </div>
      </li>
    `).join('');
    servicesContent = `
      <div class="card">
        <h1>Upcoming visits</h1>
        <p class="lede">Your scheduled visits with ${escapeHtml(orgName)}, soonest first.</p>
        <ul class="list">${rows}</ul>
        <a class="secondary" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  }
  return c.html(
    renderPortalShell({ title: 'Services', orgName, content: servicesContent }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// ============================================================================
// §9. GET /messages — the customer's read-only thread (H7c.2c)
// ============================================================================

/**
 * The customer's messages thread, oldest-first. H7d.3
 * (2026-08-16) adds a reply form at the bottom of the
 * thread; the customer can now send messages back to
 * the operator (the v1 read-only disclaimer is gone).
 *
 * The page calls markCustomerMessagesRead on initial load
 * (the customer's "reading" is implicit in the page load
 * — sets read_at on every operator-sent message in the
 * thread). Fires 'message_viewed' audit on page load.
 *
 * v2 M2+ H7d.2 (2026-08-16) — Pagination. The H7c.2 v1
 * only showed page 1 (50 oldest). H7d.2 adds both
 * "Load older" (above) and "Load newer" (below) buttons
 * using the `?before=<sentAt>` / `?after=<sentAt>` query
 * params. The helper (listMessagesPage, H7d.2) returns
 * { messages, hasMoreOlder, hasMoreNewer } so the page
 * can show/hide the nav buttons.
 *
 * v2 M2+ H7d.3 (2026-08-16) — Customer reply. The reply
 * form posts to POST /api/customer/messages (the H7d.3
 * route). The form has a textarea (with a char counter
 * to match the 2000-char limit) + a send button. The
 * form submits via fetch; on success the page reloads
 * to show the new message. The 'Replying from the portal
 * is coming soon' disclaimer is GONE (the customer can
 * now reply).
 */
portal.get('/messages', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, customer.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'your operator';

  // 1. Parse the cursor query params. ?before=<sentAt>
  //    means "show 50 messages older than <sentAt>".
  //    ?after=<sentAt> means "show 50 messages newer
  //    than <sentAt>". If neither, page 1 = the 50
  //    oldest.
  const beforeStr = c.req.query('before');
  const afterStr = c.req.query('after');
  const before = beforeStr ? parseInt(beforeStr, 10) : undefined;
  const after = afterStr ? parseInt(afterStr, 10) : undefined;
  // The helper takes exactly one of before/after. If
  // both are set, the helper uses before (older) and
  // ignores after. The route handler doesn't need to
  // enforce that — the helper does it. (Both being set
  // is a user error; the older page is the safer
  // default.)
  const { messages, hasMoreOlder, hasMoreNewer } = await listMessagesPage(
    db,
    customer.customerId,
    { before, after, limit: 50 }
  );

  // 2. Mark unread operator-sent messages as read. The
  //    customer's page load is the implicit "read" event
  //    (same on every page — the entire thread is
  //    "read" when the customer lands on the messages
  //    surface, not just the page they're viewing). The
  //    mark-read is thread-wide, not page-scoped.
  //    Fire-and-forget: the page renders even if the
  //    mark-read UPDATE fails.
  const markedRead = await markCustomerMessagesRead(db, customer.customerId);

  // 3. Audit log: 'message_viewed' (the page load).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'message_viewed',
    metadata: {
      ip,
      userAgent,
      count: messages.length,
      markedRead,
      hasMoreOlder,
      hasMoreNewer,
      cursor: before !== undefined ? `before:${before}` : after !== undefined ? `after:${after}` : 'page1',
    },
  });

  // 4. Render. v1 is read-only — no reply form, no
  //    message-input box. Each message row shows the
  //    sender (operator / customer), the timestamp, and
  //    the body (HTML-escaped, with newlines preserved).
  //    H7d.2: "Load older" button above the list (if
  //    hasMoreOlder), "Load newer" button below the list
  //    (if hasMoreNewer).
  const oldestShown = messages.length > 0 ? messages[0]!.sentAt : null;
  const newestShown = messages.length > 0 ? messages[messages.length - 1]!.sentAt : null;
  const olderHref = hasMoreOlder && oldestShown !== null
    ? `/portal/messages?before=${oldestShown}`
    : null;
  const newerHref = hasMoreNewer && newestShown !== null
    ? `/portal/messages?after=${newestShown}`
    : null;
  let messagesContent: string;
  if (messages.length === 0) {
    messagesContent = `
      <div class="card">
        <h1>Messages</h1>
        <p class="lede">No messages yet. When ${escapeHtml(orgName)} sends you a message, it'll show up here.</p>
        <a class="cta" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  } else {
    const rows = messages.map((m) => {
      const senderLabel =
        m.sentBy === 'operator'
          ? escapeHtml(orgName)
          : 'You';
      // The body is plain text (the operator's outbound
      // integration writes plain text; the page escapes
      // via escapeHtml). Newlines are preserved as <br>
      // (the page renders them as line breaks).
      const bodyHtml = escapeHtml(m.body).replace(/\n/g, '<br>');
      return `
        <li class="message ${m.sentBy === 'operator' ? 'message-from-operator' : 'message-from-customer'}">
          <div class="message-meta">
            <strong>${senderLabel}</strong>
            <span>${escapeHtml(formatMessageTime(m.sentAt))}</span>
          </div>
          <div class="message-body">${bodyHtml}</div>
        </li>
      `;
    }).join('');
    const olderButton = olderHref
      ? `<a class="messages-nav" href="${escapeHtml(olderHref)}">↑ Load older messages</a>`
      : '';
    const newerButton = newerHref
      ? `<a class="messages-nav" href="${escapeHtml(newerHref)}">↓ Load newer messages</a>`
      : '';
    // v2 M2+ H7d.3 (2026-08-16) — Customer reply form.
    // The form posts to /api/customer/messages (the H7d.3
    // route). The inline script handles the submit: it
    // POSTs via fetch, shows the success/error inline, and
    // reloads the page on success to show the new message.
    // The char counter is a small UX touch (matches the
    // 2000-char server-side limit).
    const replyForm = `
      <form id="reply-form" class="reply-form" data-msg-endpoint="/api/customer/messages" data-redirect="/portal/messages" novalidate>
        <label for="reply-body">Reply to ${escapeHtml(orgName)}</label>
        <textarea id="reply-body" name="body" rows="4" maxlength="2000" required placeholder="Type your reply here…"></textarea>
        <div class="reply-form-meta">
          <span class="reply-form-count"><span id="reply-count">0</span> / 2000</span>
          <span class="reply-form-status" id="reply-status"></span>
        </div>
        <button id="reply-submit" type="submit" class="cta">Send reply</button>
      </form>
      <script>
        (function () {
          var form = document.getElementById('reply-form');
          var body = document.getElementById('reply-body');
          var count = document.getElementById('reply-count');
          var status = document.getElementById('reply-status');
          var submit = document.getElementById('reply-submit');
          if (!form || !body || !count || !status || !submit) return;
          // Live char counter.
          body.addEventListener('input', function () {
            count.textContent = String(body.value.length);
          });
          // Submit handler.
          form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var text = body.value.trim();
            if (!text) {
              status.textContent = 'Type a message first.';
              status.className = 'reply-form-status reply-form-status-error';
              return;
            }
            submit.disabled = true;
            submit.textContent = 'Sending…';
            status.textContent = '';
            status.className = 'reply-form-status';
            fetch(form.getAttribute('data-msg-endpoint'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ body: body.value })
            }).then(function (r) {
              return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; });
            }).then(function (res) {
              if (res.ok) {
                // Success — reload the page to show the new
                // message in the thread. The bfcache-bust is
                // needed (per the cross-project memory 2026-08-11):
                // the back button would otherwise replay a
                // pre-reply state.
                var redirect = form.getAttribute('data-redirect') + '?b=' + Date.now();
                window.location.href = redirect;
                return;
              }
              submit.disabled = false;
              submit.textContent = 'Send reply';
              var msg = (res.body && (res.body.message || res.body.error)) || 'Could not send. Please try again.';
              status.textContent = msg;
              status.className = 'reply-form-status reply-form-status-error';
            }).catch(function () {
              submit.disabled = false;
              submit.textContent = 'Send reply';
              status.textContent = 'Network error. Please try again.';
              status.className = 'reply-form-status reply-form-status-error';
            });
          });
        })();
      </script>
    `;
    messagesContent = `
      <div class="card">
        <h1>Messages</h1>
        <p class="lede">Your conversation with ${escapeHtml(orgName)}, oldest first.</p>
        <ul class="messages">${rows}</ul>
        ${olderButton}
        ${newerButton}
        ${replyForm}
        <a class="secondary" href="/portal/dashboard">Back to dashboard</a>
      </div>
    `;
  }
  return c.html(
    renderPortalShell({ title: 'Messages', orgName, content: messagesContent }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §10. GET /settings/password — set a password (H7c.3c)
// ============================================================================

/**
 * The customer-facing "set a password" page. The customer
 * uses magic-link by default; this page lets them set a
 * password for faster sign-in on future visits.
 *
 * Form posts to POST /api/customer/password (the H7c.3c
 * route). The form enforces the H7b complexity rules
 * client-side (12+ chars + 1 upper + 1 lower + 1 number
 * + 1 symbol) so the customer sees errors immediately;
 * the server enforces the same rules (defense in depth).
 *
 * requireCustomer: the customer is setting their OWN
 * password; the org admin doesn't have a path to set it
 * from the operator-side.
 */
// ============================================================================
// §11. /portal/settings — settings sub-nav (H7d.4, 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — Render the settings sub-nav.
 * The sub-nav is a small horizontal list of links at the
 * top of every /portal/settings/* page. The current page
 * is highlighted (the .active class). Future settings
 * (email preferences, notifications, account delete) will
 * land here as additional <li> items.
 *
 * The nav is a single function so the styling + the
 * current-page logic is consistent across the 3
 * settings pages (overview + password + sessions). If a
 * future page needs a different nav, it can re-implement.
 *
 * @param current  the slug of the current sub-page
 *   ('overview' | 'password' | 'sessions' | 'email' | 'notifications' | 'delete')
 *   — anything else renders with no item highlighted.
 */
function renderSettingsNav(current: string): string {
  const items = [
    { slug: 'overview', label: 'Overview', href: '/portal/settings' },
    { slug: 'password', label: 'Password', href: '/portal/settings/password' },
    { slug: 'sessions', label: 'Active sessions', href: '/portal/settings/sessions' },
    { slug: 'email', label: 'Email preferences', href: '#', disabled: true },
    { slug: 'notifications', label: 'Notifications', href: '#', disabled: true },
    { slug: 'delete', label: 'Account', href: '#', disabled: true },
  ];
  const lis = items.map((it) => {
    if (it.disabled) {
      return `<li class="settings-nav-item settings-nav-item-disabled"><span>${escapeHtml(it.label)} <span class="settings-nav-soon">soon</span></span></li>`;
    }
    const cls = it.slug === current ? ' class="settings-nav-item active"' : ' class="settings-nav-item"';
    return `<li${cls}><a href="${escapeHtml(it.href)}">${escapeHtml(it.label)}</a></li>`;
  }).join('');
  return `<nav class="settings-nav" aria-label="Settings sections"><ul>${lis}</ul></nav>`;
}

// ============================================================================
// §12. GET /portal/settings — settings overview (H7d.4)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — Settings overview page. The
 * landing page for /portal/settings; lists the available
 * sub-pages with a one-line description for each. The
 * sub-nav is at the top so the user can navigate directly
 * to any settings sub-page.
 *
 * Future sub-pages (email preferences, notifications,
 * account delete) are listed in the sub-nav with a "soon"
 * badge — clicking them is a no-op (the href is "#"). The
 * list here is the source of truth for "what settings
 * exist".
 */
portal.get('/settings', requireCustomer, (c) => {
  const customer = c.get('customer');
  const displayName = customer.contactName || customer.name;
  const safeName = escapeHtml(displayName);
  const content = `
    ${renderSettingsNav('overview')}
    <div class="card">
      <h1>Settings</h1>
      <p class="lede">Hi ${safeName} — manage your portal account.</p>
      <ul class="settings-list">
        <li>
          <a href="/portal/settings/password"><strong>Password</strong></a>
          <p>Set or change the password you use to sign in to the portal.</p>
        </li>
        <li>
          <a href="/portal/settings/sessions"><strong>Active sessions</strong></a>
          <p>See the devices that are currently signed in to your portal account.</p>
        </li>
        <li>
          <span class="settings-list-soon"><strong>Email preferences</strong> <span class="settings-nav-soon">soon</span></span>
          <p>Choose which emails we send you (invoice reminders, schedule changes, etc.).</p>
        </li>
        <li>
          <span class="settings-list-soon"><strong>Notifications</strong> <span class="settings-nav-soon">soon</span></span>
          <p>Get a heads-up when something changes on your account.</p>
        </li>
        <li>
          <span class="settings-list-soon"><strong>Account</strong> <span class="settings-nav-soon">soon</span></span>
          <p>Delete your portal account and remove your data.</p>
        </li>
      </ul>
      <a class="secondary" href="/portal/dashboard">Back to dashboard</a>
    </div>
  `;
  return c.html(
    renderPortalShell({ title: 'Settings', orgName: null, content }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §13. POST /portal/settings/sessions/revoke (H7d.4)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — Revoke a single customer
 * portal session. Called by the "Log out" button on each
 * row of the /portal/settings/sessions page.
 *
 * The customer can NOT revoke their own current session
 * via this endpoint (the form excludes the current
 * session's "Log out" button + the route handler also
 * enforces the rule). Revoking the current session
 * would log the user out before the success response is
 * rendered, which is confusing UX. The user uses the
 * dashboard's "Sign out" form for that.
 *
 * Body: { sessionId: string }
 * Auth: requireCustomer
 * Response: 200 { ok: true } on success; 400 if sessionId
 *   is missing; 403 if the session is the current session;
 *   404 if the session doesn't exist (or belongs to
 *   another customer — the customerId filter hides that).
 */
portal.post('/settings/sessions/revoke', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');

  let body: { sessionId?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request', message: 'Request body must be JSON.' }, 400);
  }
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
  if (!sessionId) {
    return c.json({ error: 'invalid_request', message: 'sessionId is required.' }, 400);
  }

  // Refuse to revoke the current session via this endpoint.
  // The session's id is internal; the token is what the
  // cookie carries. We compare by looking up the session
  // row by id and comparing its token to the caller's
  // token. If they match, reject.
  const targetRow = await db
    .select({ token: schema.customerPortalSessions.token })
    .from(schema.customerPortalSessions)
    .where(
      and(
        eq(schema.customerPortalSessions.id, sessionId),
        eq(schema.customerPortalSessions.customerId, customer.customerId)
      )
    )
    .limit(1);
  if (targetRow.length === 0) {
    return c.json({ error: 'not_found', message: 'Session not found.' }, 404);
  }
  if (targetRow[0]!.token === customer.token) {
    return c.json({ error: 'cannot_revoke_current', message: 'Use Sign out to end the current session.' }, 403);
  }

  // Revoke. The customerId filter in the helper prevents
  // a user from revoking another customer's session
  // (defense in depth; the lookup above also checks).
  await revokeCustomerPortalSession(db, sessionId, customer.customerId);

  // Audit log: 'session_revoked_other' (the H7a
  // 'session_revoked' fires when the user signs out; this
  // is a different action — the user is revoking ANOTHER
  // session from the sessions page).
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'session_revoked_other',
    metadata: { ip, userAgent, revokedSessionId: sessionId },
  });

  return c.json({ ok: true });
});

// ============================================================================
// §14. GET /portal/settings/sessions — active sessions list (H7d.4)
// ============================================================================

/**
 * v2 M2+ H7d.4 (2026-08-16) — Active sessions page. Lists
 * the customer's current sessions (newest first). Each
 * row shows: device class (parsed from UA), IP, last
 * seen (relative), created (relative), and a "THIS
 * DEVICE" badge on the current row. The current row's
 * "Log out" button is hidden (the user uses Sign out for
 * that). Other rows have a "Log out" button that POSTs
 * to /portal/settings/sessions/revoke.
 *
 * v1 customer has 1 session in practice; the page still
 * works for >1 (the data model supports it).
 */
portal.get('/settings/sessions', requireCustomer, async (c) => {
  const db = getDb(c.env.DB);
  const customer = c.get('customer');
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  const userAgent = c.req.header('user-agent') ?? null;

  const sessions = await listCustomerPortalSessions(db, customer.customerId, customer.token);

  // Audit log: 'sessions_viewed' (new action).
  await writeCustomerPortalAuditLog(db, {
    customerId: customer.customerId,
    orgId: customer.orgId,
    action: 'sessions_viewed',
    metadata: { ip, userAgent, count: sessions.length },
  });

  const rows = sessions.map((s) => {
    const deviceLabel = s.userAgent ? parseUserAgentSummary(s.userAgent) : 'Unknown device';
    const ipLabel = s.ip || 'unknown IP';
    const lastSeen = s.lastSeenAt ? formatRelativeTime(Date.now() - s.lastSeenAt) : 'just now';
    const created = formatRelativeTime(Date.now() - s.createdAt);
    const currentBadge = s.isCurrent ? `<span class="session-current-badge">THIS DEVICE</span>` : '';
    const revokeButton = s.isCurrent ? '' : `<button type="button" class="session-revoke-btn" data-session-id="${escapeHtml(s.id)}">Log out</button>`;
    const revokeStatus = s.isCurrent ? '' : `<span class="session-revoke-status" data-session-id="${escapeHtml(s.id)}"></span>`;
    return `
      <li class="session-row ${s.isCurrent ? 'session-row-current' : ''}">
        <div class="session-row-main">
          <div class="session-row-title">${escapeHtml(deviceLabel)} ${currentBadge}</div>
          <div class="session-row-meta">
            <span>${escapeHtml(ipLabel)}</span>
            <span>Last seen ${escapeHtml(lastSeen)}</span>
            <span>Signed in ${escapeHtml(created)} ago</span>
          </div>
        </div>
        <div class="session-row-action">
          ${revokeButton}
          ${revokeStatus}
        </div>
      </li>
    `;
  }).join('');

  const content = `
    ${renderSettingsNav('sessions')}
    <div class="card">
      <h1>Active sessions</h1>
      <p class="lede">Devices that are currently signed in to your portal account. You can log out any device below — the device you're using right now is marked.</p>
      ${sessions.length === 0
        ? '<p class="lede">No active sessions. (This is unexpected — you should be signed in to see this page. Sign in again to fix it.)</p>'
        : `<ul class="sessions-list">${rows}</ul>`
      }
      <a class="secondary" href="/portal/settings">Back to settings</a>
    </div>
    <script>
      (function () {
        var btns = document.querySelectorAll('.session-revoke-btn');
        btns.forEach(function (btn) {
          btn.addEventListener('click', function () {
            var sessionId = btn.getAttribute('data-session-id');
            if (!sessionId) return;
            if (!confirm('Log out this device?')) return;
            btn.disabled = true;
            btn.textContent = 'Logging out…';
            var status = document.querySelector('.session-revoke-status[data-session-id="' + sessionId + '"]');
            fetch('/portal/settings/sessions/revoke', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ sessionId: sessionId })
            }).then(function (r) {
              return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; });
            }).then(function (res) {
              if (res.ok) {
                // Reload the page to reflect the new
                // sessions list (bfcache-bust).
                window.location.href = '/portal/settings/sessions?b=' + Date.now();
                return;
              }
              btn.disabled = false;
              btn.textContent = 'Log out';
              if (status) {
                status.textContent = (res.body && (res.body.message || res.body.error)) || 'Could not log out.';
                status.className = 'session-revoke-status session-revoke-status-error';
              }
            }).catch(function () {
              btn.disabled = false;
              btn.textContent = 'Log out';
              if (status) {
                status.textContent = 'Network error. Please try again.';
                status.className = 'session-revoke-status session-revoke-status-error';
              }
            });
          });
        });
      })();
    </script>
  `;
  return c.html(
    renderPortalShell({ title: 'Active sessions', orgName: null, content }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// Lightweight UA summary (just device class + browser).
function parseUserAgentSummary(ua: string): string {
  // The full H1e helper (parseUserAgent) is in
  // auth-sessions.ts; the customer portal page only needs
  // a small summary. Keep it simple.
  const lc = ua.toLowerCase();
  let os = 'Unknown OS';
  if (lc.includes('mac os') || lc.includes('macintosh')) os = 'macOS';
  else if (lc.includes('windows')) os = 'Windows';
  else if (lc.includes('iphone') || lc.includes('ipad')) os = 'iOS';
  else if (lc.includes('android')) os = 'Android';
  else if (lc.includes('linux')) os = 'Linux';
  let browser = 'Unknown browser';
  if (lc.includes('firefox/')) browser = 'Firefox';
  else if (lc.includes('edg/')) browser = 'Edge';
  else if (lc.includes('chrome/') || lc.includes('chromium/')) browser = 'Chrome';
  else if (lc.includes('safari/') && !lc.includes('chrome/')) browser = 'Safari';
  return `${browser} on ${os}`;
}

function formatRelativeTime(ms: number): string {
  if (ms < 0) ms = 0;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'}`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? '' : 's'}`;
  const month = Math.floor(day / 30);
  if (month < 12) return `${month} month${month === 1 ? '' : 's'}`;
  const year = Math.floor(day / 365);
  return `${year} year${year === 1 ? '' : 's'}`;
}

portal.get('/settings/password', requireCustomer, (c) => {
  const customer = c.get('customer');
  const displayName = customer.contactName || customer.name;
  const safeName = escapeHtml(displayName);
  const content = `
    ${renderSettingsNav('password')}
    <div class="card">
      <h1>Set a password</h1>
      <p class="lede">Hi ${safeName} — set a password to sign in faster on future visits. You can still use the magic-link sign-in if you prefer.</p>
      <form id="password-form" class="settings-form" novalidate>
        <div class="field">
          <label for="password">New password</label>
          <input
            type="password"
            id="password"
            name="password"
            autocomplete="new-password"
            required
            minlength="12"
            placeholder="At least 12 characters"
          />
        </div>
        <div class="field">
          <label for="confirmPassword">Confirm password</label>
          <input
            type="password"
            id="confirmPassword"
            name="confirmPassword"
            autocomplete="new-password"
            required
            minlength="12"
            placeholder="Type the password again"
          />
        </div>
        <ul class="password-rules" id="password-rules">
          <li data-rule="length">At least 12 characters</li>
          <li data-rule="upper">At least 1 uppercase letter (A-Z)</li>
          <li data-rule="lower">At least 1 lowercase letter (a-z)</li>
          <li data-rule="number">At least 1 number (0-9)</li>
          <li data-rule="symbol">At least 1 symbol (!@#$%…)</li>
        </ul>
        <button id="submit-btn" type="submit" class="cta">Set password</button>
      </form>
      <div id="status"></div>
      <a class="secondary" href="/portal/settings">Back to settings</a>
    </div>
    <script>
      (function () {
        var form = document.getElementById('password-form');
        var pw = document.getElementById('password');
        var cpw = document.getElementById('confirmPassword');
        var btn = document.getElementById('submit-btn');
        var status = document.getElementById('status');
        var rules = document.getElementById('password-rules');
        if (!form || !pw || !cpw || !btn) return;
        function checkRules(v) {
          var items = rules.querySelectorAll('li');
          var r = v.length >= 12;
          var u = /[A-Z]/.test(v);
          var l = /[a-z]/.test(v);
          var n = /[0-9]/.test(v);
          var s = /[!@#$%^&*()_+\\-=\\[\\]{};':"\\\\|,.<>\\/?~\`]/.test(v);
          var map = { length: r, upper: u, lower: l, number: n, symbol: s };
          for (var i = 0; i < items.length; i++) {
            var k = items[i].getAttribute('data-rule');
            items[i].classList.toggle('met', !!map[k]);
          }
          btn.disabled = !(r && u && l && n && s && v === cpw.value);
        }
        pw.addEventListener('input', function () { checkRules(pw.value); });
        cpw.addEventListener('input', function () { checkRules(pw.value); });
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          btn.disabled = true;
          btn.textContent = 'Setting password…';
          status.innerHTML = '<div class="status status-info">Setting your password.</div>';
          fetch('/api/customer/password', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: pw.value, confirmPassword: cpw.value })
          }).then(function (r) {
            return r.json().then(function (body) { return { ok: r.ok, status: r.status, body: body }; });
          }).then(function (res) {
            if (res.ok) {
              status.innerHTML = '<div class="status status-success">Password set. You can now sign in with your email and password.</div>';
              form.style.display = 'none';
              btn.textContent = 'Done';
            } else if (res.status === 400 && res.body && res.body.error === 'password_mismatch') {
              btn.disabled = false;
              btn.textContent = 'Set password';
              status.innerHTML = '<div class="status status-error">Passwords do not match.</div>';
            } else if (res.status === 400 && res.body && res.body.error === 'weak_password') {
              btn.disabled = false;
              btn.textContent = 'Set password';
              var errs = (res.body && res.body.errors) || ['Password is too weak.'];
              var html = '<div class="status status-error">';
              for (var i = 0; i < errs.length; i++) {
                html += '<div>' + errs[i] + '</div>';
              }
              html += '</div>';
              status.innerHTML = html;
            } else {
              btn.disabled = false;
              btn.textContent = 'Set password';
              status.innerHTML = '<div class="status status-error">' + ((res.body && (res.body.message || res.body.error)) || 'Could not set password.') + '</div>';
            }
          }).catch(function () {
            btn.disabled = false;
            btn.textContent = 'Set password';
            status.innerHTML = '<div class="status status-error">Network error. Please try again.</div>';
          });
        });
      })();
    </script>
  `;
  return c.html(
    renderPortalShell({ title: 'Set password', orgName: null, content }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// ============================================================================
// §15. GET /portal/* — Tidy-branded 404 catch-all (H7d.9)
// ============================================================================

/**
 * v2 M2+ H7d.9 (2026-08-16) — Tidy-branded 404 for any
 * /portal/* path that didn't match a real route. The
 * route is the LAST definition on the portal sub-app
 * (after all the specific /portal/* + /portal/bids/:id
 * + /portal/settings/* paths) so it only fires for
 * unmatched paths. Returns 404 + a Tidy-branded page
 * (the same shell as the rest of the portal).
 *
 * The 404 is intentionally NOT behind requireCustomer
 * — if the customer is signed out and types a bad URL,
 * we still want to show the same Tidy-branded "page
 * not found" page (the customer isn't redirected to
 * /portal/login because we don't know if the URL they
 * were trying to reach is auth-required or not; the
 * 404 is the safer answer).
 *
 * The page has 2 actions: "Back to dashboard" (for
 * signed-in customers; falls back to "Back to sign in"
 * if no cookie) and "Sign in" (the fallback). Both
 * use the .secondary / .cta class set.
 */
portal.get('*', (c) => {
  const cookieHeader = c.req.header('cookie') ?? '';
  const hasSession = cookieHeader.includes('tidy_customer_session=');
  const backHref = hasSession ? '/portal/dashboard' : '/portal/login';
  const backLabel = hasSession ? 'Back to dashboard' : 'Back to sign in';
  const content = `
    <div class="card">
      <h1>Page not found</h1>
      <p class="lede">We couldn't find what you were looking for. The link may be out of date, or the page may have moved.</p>
      <div class="portal-404-actions">
        <a class="cta" href="${backHref}">${backLabel}</a>
      </div>
    </div>
  `;
  return c.html(
    renderPortalShell({ title: 'Page not found', orgName: null, content }),
    404,
    { 'Cache-Control': 'no-store' }
  );
});

export default portal;
