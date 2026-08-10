/**
 * /app — the signed-in dashboard.
 *
 * v0.2 surface:
 *   - If a session exists: show user + active org + a few empty-state cards
 *     for the upcoming modules (Bids, Customers, Invoices).
 *   - If no session: show a sign-in form (with a sign-up toggle).
 *   - Sign out: button that calls /api/auth/sign-out, then redirects to /.
 *
 * All HTML is server-rendered. The form uses progressive enhancement: it
 * works as a plain POST, but JS makes it feel like an SPA (no full reload).
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { createAuth } from '../lib/auth';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary, APP_TOPNAV } from '../lib/page';

const app = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Resolve the session (if any) on every /app request.
app.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

function renderDashboard({ user, orgs, trial, hasBids, hasCustomers, hasProspects, currentPath }: { user: SessionUser; orgs: OrgSummary[]; trial?: import('../lib/page').TrialState; hasBids: boolean; hasCustomers: boolean; hasProspects: boolean; currentPath: string }): string {
  const orgsList = orgs.length > 0
    ? orgs.map(o => `
        <div class="card" style="margin-top:12px;">
          <div class="card-label">${escape(o.role)}${o.isActive ? ' · active' : ''}</div>
          <div class="card-value">${escape(o.name)}</div>
        </div>
      `).join('')
    : '<p class="lede" style="color:var(--paper-3); margin-top:12px;">No organizations yet.</p>';

  const body = `
    <div class="shell">
      <div class="cream-section" style="margin-top:24px;">
      <div class="greeting reveal">
        <span class="eyebrow">Signed in</span>
        <h1>Welcome, ${escape(user.name)}.</h1>
        <p class="lede">Your Tidy workspace is ready. Build your first bid below.</p>
      </div>

      <div class="card" style="margin-top:24px;">
        <div class="card-label">Account</div>
        <div class="card-value" data-bind-email>${escape(user.email)}</div>
        <div class="org-row">
          <span>●</span>
          <span>${orgs.length} ${orgs.length === 1 ? 'organization' : 'organizations'}</span>
        </div>
        <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
          <a class="btn btn-sm" href="/app/profile" title="Your name + forwarding email">Your profile</a>
          <a class="btn btn-sm" href="/app/org-settings" title="Org name + email FROM address">Org settings</a>
        </div>
        ${orgsList}
      </div>

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">01</span>
          <span class="modules-section-title">Data</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/customers">
            <img src="/imgs/illus-customers-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Customers</h3>
          </a>
          <a class="module" href="/app/buildings">
            <img src="/imgs/illus-buildings-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Buildings</h3>
          </a>
          <a class="module" href="/app/profiles">
            <img src="/imgs/illus-profiles-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Price Profiles</h3>
          </a>
          <a class="module" href="/app/team">
            <img src="/imgs/illus-team-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Team</h3>
          </a>
          <a class="module" href="/app/import">
            <img src="/imgs/illus-import-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Import</h3>
          </a>
        </div>
      </section>

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">02</span>
          <span class="modules-section-title">Active Work</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/prospects">
            <img src="/imgs/illus-prospects-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Prospects</h3>
          </a>
          <a class="module" href="/app/bids">
            <img src="/imgs/illus-bids-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Bids</h3>
          </a>
        </div>
      </section>

      <section class="modules-section">
        <h2 class="modules-section-header">
          <span class="modules-section-eyebrow">03</span>
          <span class="modules-section-title">Tracking &amp; Billing</span>
        </h2>
        <div class="modules modules-3x3">
          <a class="module" href="/app/pipeline">
            <img src="/imgs/illus-pipeline-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Pipeline</h3>
          </a>
          <a class="module" href="/app/lost-bids">
            <img src="/imgs/illus-lost-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Lost</h3>
          </a>
          <a class="module" href="/app/invoices">
            <img src="/imgs/illus-invoices-2k.png" alt="" loading="lazy" />
            <h3 class="module-title">Invoices</h3>
          </a>
        </div>
      </section>

      ${!hasBids && !hasCustomers ? `
      <div class="onboard-card" style="margin-top:40px;">
        <div class="onboard-eyebrow">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1l1.6 4.4L13 7l-4.4 1.6L7 13l-1.6-4.4L1 7l4.4-1.6L7 1z"/></svg>
          First time here?
        </div>
        <h2 style="margin:8px 0 8px; font-size:24px;">Drop a CSV. See Tidy fill up in 30 seconds.</h2>
        <p class="lede" style="margin:0 0 24px; max-width:620px;">A sample CSV with <strong>22 realistic commercial-cleaning bids</strong> across 5 price profiles (daytime commercial, night janitorial, medical-grade, daycare-safe, residential common areas) — office, medical, school, restaurant, gym, bank, church, co-working, apartments, daycare, and more. Customers, buildings, and profiles are <strong>auto-created</strong> on import. Drag it in to see the kanban, the PDF proposals, and the customer history populate instantly.</p>
        <div class="onboard-cta">
          <a class="btn btn-primary" href="/app/import">Import sample data</a>
          <a class="btn" href="/app/bids/new">Or build a bid manually →</a>
        </div>
        <div class="onboard-meta">No card required. 14-day trial, full Business tier.</div>
      </div>
      ` : ''}

      ${hasBids && !hasProspects ? `
      <div class="onboard-card" data-seed-card style="margin-top:40px;">
        <div class="onboard-eyebrow">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="6"/><path d="M7 4v3l2 2"/></svg>
          Almost there
        </div>
        <h2 style="margin:8px 0 8px; font-size:24px;">Want to see the rest of the workspace?</h2>
        <p class="lede" style="margin:0 0 24px; max-width:620px;">One click adds <strong>5 sample prospects</strong> (one per pipeline stage) and <strong>3 invoices</strong> built from your won bids — one paid, one sent, one draft. Idempotent: skips anything you've already created.</p>
        <div class="onboard-cta">
          <button class="btn btn-primary" id="seed-sample-btn" type="button">Populate sample prospects + invoices</button>
        </div>
        <div id="seed-result" style="margin-top:16px;"></div>
      </div>
      ` : ''}
      </div>

      <div class="footer">
        <div>Tidy v0.8 · <a href="/">marketing site</a></div>
      </div>

      ${hasBids && !hasProspects ? `
      <script>
        (function () {
          var btn = document.getElementById('seed-sample-btn');
          var result = document.getElementById('seed-result');
          if (!btn) return;
          btn.addEventListener('click', async function () {
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Populating…';
            result.innerHTML = '';
            try {
              var res = await fetch('/api/seed/sample-data', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              var data = await res.json();
              if (!res.ok) {
                result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">Could not populate: ' + (data.message || data.error || res.status) + '</div>';
                btn.disabled = false;
                btn.textContent = oldText;
                return;
              }
              var p = data.prospects || {};
              var i = data.invoices || {};
              var parts = [];
              if (p.created > 0) parts.push(p.created + ' prospect' + (p.created === 1 ? '' : 's'));
              if (i.created > 0) parts.push(i.created + ' invoice' + (i.created === 1 ? '' : 's'));
              var msg = parts.length > 0
                ? '✓ Added ' + parts.join(' and ') + '.'
                : '✓ Nothing new to add (everything already exists).';
              result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">' + msg + ' <a href="/app" style="color:var(--accent);">Refresh</a> to see them.</div>';
              btn.textContent = 'Done';
            } catch (err) {
              result.innerHTML = '<div style="color:var(--paper-2);font-size:14px;">Network error.</div>';
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        })();
      </script>
      ` : ''}
    </div>
  `;
  return renderShell({ title: `Tidy · ${user.name}`, body, env: 'signed-in', user, orgs, trial, topnav: APP_TOPNAV, currentPath });
}

function renderSignIn({ error }: { error: string | null }): string {
  const body = `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark">T</span>
          <span style="font-family:'Fraunces',Georgia,serif;font-size:20px;font-weight:500;letter-spacing:-0.02em;">Tidy</span>
        </div>
        <h1 id="form-title">Sign in to Tidy</h1>
        <p class="auth-sub" id="form-sub">Welcome back. Pick up where you left off.</p>

        <div class="tabs" role="tablist">
          <button class="tab active" data-tab="signin" role="tab">Sign in</button>
          <button class="tab" data-tab="signup" role="tab">Sign up</button>
        </div>

        <div class="error" id="form-error">${error ? escape(error) : ''}</div>

        <form id="auth-form" autocomplete="on" novalidate>
          <div class="field" data-field="name" style="display:none;">
            <label for="f-name">Name</label>
            <input id="f-name" name="name" type="text" placeholder="Your name" autocomplete="name" />
          </div>
          <div class="field">
            <label for="f-email">Email</label>
            <input id="f-email" name="email" type="email" required placeholder="you@company.com" autocomplete="email" />
          </div>
          <div class="field">
            <label for="f-password">Password</label>
            <input id="f-password" name="password" type="password" required minlength="8" placeholder="At least 8 characters" autocomplete="current-password" />
          </div>
          <div class="submit-row">
            <button class="btn btn-primary" type="submit" id="submit-btn">Sign in</button>
          </div>
        </form>

        <div class="auth-footer">
          <a href="/">← Back to Tidy marketing site</a>
        </div>
      </div>
    </div>

    <script>
      (function () {
        // Default to signin, but flip to signup if the URL asks
        // (e.g. /app?mode=signup — what the marketing "Sign up" CTA
        // uses). Without this, a fresh visitor clicking Sign up in
        // the topnav lands on the signin form and gets confused.
        var initialMode = 'signin';
        try {
          var sp = new URLSearchParams(window.location.search);
          if (sp.get('mode') === 'signup') initialMode = 'signup';
        } catch (e) {}
        var mode = initialMode;
        var form = document.getElementById('auth-form');
        var nameField = form.querySelector('[data-field="name"]');
        var nameInput = form.querySelector('#f-name');
        var passwordInput = form.querySelector('#f-password');
        var submitBtn = document.getElementById('submit-btn');
        var errorEl = document.getElementById('form-error');
        var titleEl = document.getElementById('form-title');
        var subEl = document.getElementById('form-sub');
        var emailInput = form.querySelector('#f-email');

        function applyMode(next) {
          document.querySelectorAll('[data-tab]').forEach(function (t) { t.classList.remove('active'); });
          var tab = document.querySelector('[data-tab="' + next + '"]');
          if (tab) tab.classList.add('active');
          mode = next;
          if (next === 'signup') {
            nameField.style.display = 'flex';
            nameInput.required = true;
            passwordInput.setAttribute('autocomplete', 'new-password');
            submitBtn.textContent = 'Create account';
            titleEl.textContent = 'Create your Tidy account';
            subEl.textContent = 'Start a 14-day trial. No card required.';
          } else {
            nameField.style.display = 'none';
            nameInput.required = false;
            passwordInput.setAttribute('autocomplete', 'current-password');
            submitBtn.textContent = 'Sign in';
            titleEl.textContent = 'Sign in to Tidy';
            subEl.textContent = 'Welcome back. Pick up where you left off.';
          }
          errorEl.classList.remove('show');
        }

        document.querySelectorAll('[data-tab]').forEach(function (tab) {
          tab.addEventListener('click', function () {
            applyMode(tab.getAttribute('data-tab'));
          });
        });

        // Apply the initial mode (signin or signup) on page load.
        applyMode(initialMode);

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          errorEl.classList.remove('show');
          submitBtn.disabled = true;
          var oldText = submitBtn.textContent;
          submitBtn.textContent = mode === 'signin' ? 'Signing in…' : 'Creating account…';

          var endpoint = mode === 'signin' ? '/api/auth/sign-in/email' : '/api/auth/sign-up/email';
          var body = { email: emailInput.value, password: passwordInput.value };
          if (mode === 'signup') body.name = nameInput.value;

          try {
            var res = await fetch(endpoint, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify(body)
            });
            if (res.ok) {
              // Race fix: the fetch response carries Set-Cookie (the session
              // + session_data cookies). Browsers commit those cookies
              // asynchronously; if we navigate immediately with
              // window.location.href, the next request can race the
              // cookie commit and miss the cookies — some users see
              // a blank sign-in form on first navigation and the
              // dashboard only after a manual refresh.
              //
              // Fix: small setTimeout (80ms) + window.location.replace
              // (which forces a hard navigation, no back-button state).
              // The setTimeout gives the browser a tick to commit the
              // cookies; replace() guarantees the navigation is honored
              // even if the user is mid-click on something else.
              setTimeout(function () {
                window.location.replace('/app');
              }, 80);
              return;
            }
            var data = {};
            try { data = await res.json(); } catch (err) {}
            var msg = (data && (data.message || data.error)) || ('Sign-in failed (' + res.status + ').');
            errorEl.textContent = msg;
            errorEl.classList.add('show');
          } catch (err) {
            errorEl.textContent = 'Network error. Please try again.';
            errorEl.classList.add('show');
          } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = oldText;
          }
        });
      })();
    </script>
  `;
  return renderShell({ title: 'Sign in to Tidy', body, env: 'signed-out', user: null });
}

// GET /app
app.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.html(renderSignIn({ error: null }), 200, { 'Cache-Control': 'no-store' });
  }

  // Load the user's orgs (cookie-driven, sets `isActive` on the active one).
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;

  // For the first-run onboarding card, count bids + customers in the
  // active org. Cheap COUNT queries; no caching — the dashboard's
  // Cache-Control: no-store makes this acceptable.
  let hasBids = false;
  let hasCustomers = false;
  let hasProspects = false;
  if (activeOrgId) {
    try {
      const db = getDb(c.env.DB);
      const bidCount = await db
        .select({ id: schema.bids.id })
        .from(schema.bids)
        .where(eq(schema.bids.orgId, activeOrgId))
        .limit(1);
      hasBids = bidCount.length > 0;
      const customerCount = await db
        .select({ id: schema.customers.id })
        .from(schema.customers)
        .where(eq(schema.customers.orgId, activeOrgId))
        .limit(1);
      hasCustomers = customerCount.length > 0;
      const prospectCount = await db
        .select({ id: schema.prospects.id })
        .from(schema.prospects)
        .where(eq(schema.prospects.orgId, activeOrgId))
        .limit(1);
      hasProspects = prospectCount.length > 0;
    } catch (err) {
      console.error('dashboard: failed to count bids/customers/prospects', err);
    }
  }

  return c.html(
    renderDashboard({ user, orgs: orgs as OrgSummary[], trial, hasBids, hasCustomers, hasProspects, currentPath: c.req.path }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default app;
