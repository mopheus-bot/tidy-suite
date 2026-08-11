/**
 * /invite/:token — public invite-accept page.
 *
 * v0.8 (week 10+). Three states:
 *   1. Logged out + valid token → "Sign up or sign in to accept"
 *   2. Logged in + valid token + matching email → "Accept invite" button
 *   3. Already accepted / expired → error message
 *
 * All data fetched via GET /api/invites/:token (public preview).
 * Mutation via POST /api/invites/:token/accept (auth required).
 */
import { Hono } from 'hono';
import { escape, renderShell, type SessionUser } from '../lib/page';
import { createAuth } from '../lib/auth';

const app = new Hono<{
  Bindings: { AUTH_SECRET: string; BETTER_AUTH_URL?: string };
  Variables: { user: SessionUser | null };
}>();

// Resolve session (if any). Same pattern as the rest of the /app routes.
app.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env as never);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

app.get('/:token', async (c) => {
  const token = c.req.param('token');
  if (!token) return c.text('Missing token', 400);

  // Fetch the preview. If the token is invalid or used, we get a 4xx
  // and we render an error page.
  const base = c.env.BETTER_AUTH_URL || 'https://tidyhq.app';
  const previewRes = await fetch(`${base}/api/invites/${encodeURIComponent(token)}`, {
    headers: c.req.raw.headers,
  });
  const preview = previewRes.ok ? ((await previewRes.json()) as {
    orgName: string;
    role: 'admin' | 'member';
    inviterName: string | null;
    expiresAt: number;
    isExpired: boolean;
    isAccepted: boolean;
  }) : null;

  const user = c.get('user');
  const meEmailMatches =
    user && preview && user.email.toLowerCase() === (preview as unknown as { inviterEmail?: string }) ? false : true;
  // Note: the preview doesn't echo the invited email (privacy). The
  // accept endpoint does the match check and returns 403 + the
  // expected email if the user is signed in with the wrong address.
  // We display a generic "sign in / sign up" CTA here, and the
  // accept attempt surfaces the mismatch in the toast.

  let body: string;
  let title = 'Invite';

  if (!preview) {
    title = 'Invite not found';
    body = `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
            <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
          </div>
          <h1>Invite not found</h1>
          <p class="auth-sub">This invite link is invalid, has been used, or has been cancelled. Ask the person who invited you to send a new one.</p>
          <div class="auth-footer">
            <a href="/">← Back to Tidy</a>
          </div>
        </div>
      </div>
    `;
  } else if (preview.isExpired) {
    title = 'Invite expired';
    body = `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
            <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
          </div>
          <h1>Invite expired</h1>
          <p class="auth-sub">This invite expired. Ask ${escape(preview.inviterName ?? 'the person who invited you')} to send a new one to ${escape(preview.orgName)}.</p>
          <div class="auth-footer">
            <a href="/">← Back to Tidy</a>
          </div>
        </div>
      </div>
    `;
  } else if (preview.isAccepted) {
    title = 'Invite already used';
    body = `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
            <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
          </div>
          <h1>Already accepted</h1>
          <p class="auth-sub">This invite has been used. If you're a member of ${escape(preview.orgName)}, sign in to access it.</p>
          <div class="auth-footer">
            <a href="/app">Open Tidy →</a>
          </div>
        </div>
      </div>
    `;
  } else {
    // Valid pending invite. Show the preview + accept CTA.
    const inviterLine = preview.inviterName
      ? `${escape(preview.inviterName)} added you to <strong>${escape(preview.orgName)}</strong> on Tidy.`
      : `You've been invited to <strong>${escape(preview.orgName)}</strong> on Tidy.`;

    const expiresInDays = Math.max(0, Math.ceil((preview.expiresAt - Date.now()) / (24 * 60 * 60 * 1000)));
    const roleLabel = preview.role === 'admin' ? 'admin' : 'member';

    const cta = user
      ? `<button class="btn btn-primary" id="accept-btn" type="button">Accept invite</button>
         <span class="field-hint" id="accept-status" style="margin-left:8px;"></span>
         <p style="font-size:13px;color:var(--paper-3);margin-top:12px;">Signed in as <strong>${escape(user.email)}</strong>. <a href="/api/auth/sign-out" style="color:var(--paper-2);">Sign out</a> to switch accounts.</p>`
      : `<p style="font-size:14px;color:var(--paper-2);margin:16px 0;">Sign in or create an account to accept. The invite is tied to the email it was sent to.</p>
         <div class="submit-row">
           <a class="btn btn-primary" href="/app?invite=${escapeAttr(token)}&mode=signin">Sign in</a>
           <a class="btn" href="/app?invite=${escapeAttr(token)}&mode=signup">Create account</a>
         </div>`;

    body = `
      <div class="auth-shell">
        <div class="auth-card" style="max-width:480px;">
          <div class="auth-brand">
            <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
            <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
          </div>
          <h1>You're invited.</h1>
          <p class="auth-sub">${inviterLine}</p>
          <p style="font-size:14px;color:var(--paper-2);margin:16px 0 24px;">You'll join as a <strong>${roleLabel}</strong>. Expires in ${expiresInDays} day${expiresInDays === 1 ? '' : 's'}.</p>
          <div id="cta-row">${cta}</div>
          <div class="auth-footer">
            <a href="/">← Back to Tidy</a>
          </div>
        </div>
      </div>

      <script>
        (function () {
          var token = ${JSON.stringify(token)};
          var btn = document.getElementById('accept-btn');
          if (!btn) return;
          var status = document.getElementById('accept-status');
          btn.addEventListener('click', async function () {
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Accepting…';
            status.textContent = '';
            try {
              var res = await fetch('/api/invites/' + encodeURIComponent(token) + '/accept', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              var data = await res.json();
              if (res.ok) {
                status.textContent = '✓ Accepted — redirecting…';
                status.style.color = 'var(--success, #6B9E6E)';
                setTimeout(function () { window.location.href = '/app/team'; }, 800);
              } else {
                status.textContent = data.message || data.error || 'Failed';
                status.style.color = 'var(--danger, #C75A3C)';
                btn.disabled = false;
                btn.textContent = oldText;
              }
            } catch (err) {
              status.textContent = 'Network error';
              status.style.color = 'var(--danger, #C75A3C)';
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        })();
      </script>
    `;
  }

  return c.html(renderShell({ title, body, env: user ? 'signed-in' : 'signed-out', user }), 200, { 'Cache-Control': 'no-store' });
});

export default app;
