/**
 * /app/crew/sign-in — Crew magic-link request page.
 *
 * Crew members don't have passwords. They enter their email, we
 * POST to /api/crew/magic-link/request, and a fresh sign-in link
 * is emailed. The page always says "check your email" (even for
 * non-crew emails — we don't leak whether the email exists).
 */
import { Hono } from 'hono';
import { createAuth } from '../lib/auth';
import type { Env } from '../lib/env';
import { renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { loadUserOrgs } from '../lib/auth-middleware';

const appCrewSignIn = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appCrewSignIn.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appCrewSignIn.get('/sign-in', async (c) => {
  const user = c.get('user');
  const { orgs } = user ? await loadUserOrgs(c, user) : { orgs: [] as OrgSummary[] };

  const next = c.req.query('next') ?? '/app/crew';

  const body = `
    <div class="crew-signin-shell">
      <div class="crew-signin-card">
        <div class="crew-signin-brand">
          <span style="font-family:'Fraunces', Georgia, serif; font-size:32px; font-weight:600; color: var(--accent-yellow); letter-spacing: -0.02em;">TidySuite</span>
          <span style="font-family:'JetBrains Mono', ui-monospace, monospace; font-size:12px; letter-spacing: 0.12em; color: var(--accent-yellow); margin-left: 8px;">CREW</span>
        </div>

        <h1 style="font-family:'Fraunces', Georgia, serif; font-weight:500; font-size:24px; color:var(--paper); margin: 0 0 8px;">Sign in to Tidy Crew</h1>
        <p class="muted" style="margin: 0 0 24px; font-size:15px; line-height:1.5;">Enter your email. We'll send you a one-time sign-in link — no password needed.</p>

        <form id="signin-form">
          <div class="form-field" style="margin-bottom: 16px;">
            <label class="form-label" for="email" style="display:block; font-size:13px; font-weight:500; color:var(--paper-2); margin-bottom:6px;">Email</label>
            <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" style="width:100%; box-sizing:border-box; background: rgba(255,255,255,0.06); border: 1px solid var(--rule); border-radius: 10px; padding: 14px 16px; color: var(--paper); font-family: inherit; font-size: 16px; outline: none;" />
          </div>
          <div id="form-status" class="form-status" hidden></div>
          <button class="btn btn-cta" type="submit" id="submit-btn" style="width:100%; padding: 14px 20px; border: 0; border-radius: 12px; font-family: inherit; font-size: 15px; font-weight: 600; cursor: pointer;">Send me a sign-in link</button>
        </form>

        <p class="muted" style="margin: 24px 0 0; font-size: 13px; text-align: center;">Don't have access yet? Ask your team lead to add you to the crew.</p>
      </div>
    </div>

    <style>
      .crew-signin-shell {
        max-width: 420px; margin: 0 auto; padding: 64px 16px;
        min-height: 100vh;
        display: flex; align-items: center; justify-content: center;
      }
      .crew-signin-card {
        background: var(--ink-2);
        border: 1px solid var(--rule);
        border-radius: 18px;
        padding: 36px 32px;
        width: 100%;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.4);
      }
      .crew-signin-brand { margin-bottom: 28px; }
      .form-status {
        margin: 0 0 14px; padding: 10px 14px;
        border-radius: 10px; font-size: 14px;
      }
      .form-status.success {
        background: rgba(107, 158, 110, 0.18);
        color: #b4d9b6;
      }
      .form-status.error {
        background: rgba(199, 90, 60, 0.18);
        color: #f0b8a8;
      }
    </style>

    <script>
      (function () {
        var form = document.getElementById('signin-form');
        var status = document.getElementById('form-status');
        var submit = document.getElementById('submit-btn');

        function showStatus(msg, kind) {
          status.hidden = false;
          status.className = 'form-status ' + (kind || '');
          status.textContent = msg;
        }

        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          submit.disabled = true;
          var oldText = submit.textContent;
          submit.textContent = 'Sending…';
          status.hidden = true;

          var email = form.email.value.trim();
          if (!email) { showStatus('Email is required.', 'error'); submit.disabled = false; submit.textContent = oldText; return; }

          try {
            var res = await fetch('/api/crew/magic-link/request', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ email: email })
            });
            if (res.ok) {
              showStatus('Check your email — the sign-in link is on its way. It expires in 24 hours.', 'success');
              form.reset();
            } else {
              var data = await res.json().catch(function () { return {}; });
              showStatus(data.message || data.error || 'Failed to send the link.', 'error');
            }
          } catch (err) {
            showStatus('Network error.', 'error');
          } finally {
            submit.disabled = false;
            submit.textContent = oldText;
          }
        });
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: 'Sign in · Tidy Crew',
      body,
      env: user ? 'signed-in' : 'signed-out',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCrewSignIn;
