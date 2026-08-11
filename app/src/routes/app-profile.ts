/**
 * /app/profile — current user's profile.
 *
 * Lets the operator edit their name and forwarding email. The
 * forwarding email is the BCC address for any emails Tidy sends
 * on the operator's behalf (currently the lost-bids re-engage
 * flow; future: bid_sent, invoice_sent, etc.). It's a per-user
 * field, not per-org, because the operator's main inbox is theirs
 * regardless of which org they're currently viewing.
 *
 * Saves via PATCH /api/me (see routes/me.ts). The page is a thin
 * shell — most of the logic is in the API + the auth-middleware
 * that loads forwardingEmail on every request.
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
  APP_TOPNAV,
} from '../lib/page';
import { loadUserOrgs, getTrialState, type AppContext } from '../lib/auth-middleware';

const appProfile = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appProfile.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    const u = (session?.user as SessionUser) ?? null;
    if (u) {
      // Read the forwarding email up-front so the page can render
      // the current value. requireAuth would do this for protected
      // routes, but this page is a public-ish shell (redirects to
      // /app if no session) so we resolve it here.
      const db = getDb(c.env.DB);
      const row = await db
        .select({ forwardingEmail: schema.user.forwardingEmail })
        .from(schema.user)
        .where(eq(schema.user.id, u.id))
        .limit(1);
      u.forwardingEmail = row[0]?.forwardingEmail ?? null;
    }
    c.set('user', u);
  } catch {
    c.set('user', null);
  }
  await next();
});

appProfile.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  const trial = activeOrg ? await getTrialState(c, activeOrg.id) : undefined;
  const body = renderProfileBody(user);
  return c.html(
    renderShell({
      title: 'Profile · Tidy',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

function renderProfileBody(user: SessionUser): string {
  const forwarding = user.forwardingEmail ?? '';
  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Your account</span>
          <h1>Profile</h1>
          <p class="page-sub">Your name shows on bids you send. Your forwarding email gets a copy of every re-engage (and future emails) so you have a record in your main inbox.</p>
        </div>
      </div>
      <form id="profile-form" class="cream-card-sm" style="max-width:560px;margin-top:8px;" novalidate>
        <div class="field">
          <label for="f-name">Name</label>
          <input id="f-name" name="name" type="text" maxlength="100" value="${escape(user.name)}" />
          <span class="field-hint">Shown to your customers on proposals and emails.</span>
        </div>
        <div class="field" style="margin-top:14px;">
          <label for="f-email-ro">Email</label>
          <input id="f-email-ro" type="email" value="${escape(user.email)}" disabled />
          <span class="field-hint">To change your sign-in email, contact support.</span>
        </div>
        <div class="field" style="margin-top:14px;">
          <label for="f-forwarding-email">Forwarding email</label>
          <input id="f-forwarding-email" name="forwardingEmail" type="email" maxlength="254" value="${escape(forwarding)}" placeholder="e.g. you@gmail.com" />
          <span class="field-hint">Optional. When set, every email Tidy sends on your behalf is BCC'd here so you have a copy in your main inbox. Leave blank to disable.</span>
        </div>
        <div style="margin-top:18px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Save</button>
          <a class="btn btn-ghost" href="/app">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>
    </div>
    <script>
      (function () {
        var form = document.getElementById('profile-form');
        if (!form) return;
        var status = form.querySelector('[data-status]');
        var saveBtn = form.querySelector('button[type="submit"]');
        var oldText = saveBtn.textContent;
        form.addEventListener('submit', async function (e) {
          e.preventDefault();
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving…';
          if (status) status.textContent = '';
          var name = document.getElementById('f-name').value.trim();
          var fe = document.getElementById('f-forwarding-email').value.trim();
          try {
            var res = await fetch('/api/me', {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                name: name,
                forwardingEmail: fe === '' ? null : fe,
              }),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              if (status) status.textContent = 'Saved';
              saveBtn.textContent = 'Saved';
              setTimeout(function () { saveBtn.textContent = oldText; saveBtn.disabled = false; }, 1200);
            } else {
              saveBtn.disabled = false;
              saveBtn.textContent = oldText;
              if (status) status.textContent = data.message || data.error || 'Failed';
            }
          } catch (err) {
            saveBtn.disabled = false;
            saveBtn.textContent = oldText;
            if (status) status.textContent = 'Network error';
          }
        });
      })();
    </script>
  `;
}

export default appProfile;
