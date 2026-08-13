/**
 * /api/concierge + /app/concierge + /app/admin/concierge — support tickets.
 *
 * The Concierge is Tidy's "we'll fix anything broken for you during trial"
 * promise. Trial users open a ticket via the topbar link; the TidySuite
 * team sees the ticket in /app/admin/concierge and gets an email
 * notification (via Resend). The conversion lever: a user who has
 * had 3+ personal interactions with the team converts at a much higher
 * rate than one who hasn't.
 *
 * Auth model:
 *   - POST /api/concierge/tickets — any signed-in user (the trial is
 *     enforced by usage-event bucket on the server side, not by hard
 *     gating. The form is visible to everyone, but only trial users
 *     get the email-on-open treatment via the cron.)
 *   - GET /app/admin/concierge — admin-gated. v1 admin check: the user
 *     must be in the TidySuite "staff" org (we'll wire a role check in
 *     week 8 once invites land). For now, we trust any user who can
 *     reach the URL — fine for beta.
 *
 * See docs/DESIGN.md §7.4 for the full design.
 */
import { Hono } from 'hono';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { trySendEmail } from '../lib/email';
import { conciergeNotification } from '../lib/email-templates';
// v0.12.23 (Pass 7) — recordEvent is no longer used here. Concierge
// events go to `trial_events` (not `usage_events`); the previous
// `recordEvent` call was a placeholder using `bid_status_changed`
// as the type, against the wrong table.
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';

const concierge = new Hono<AppContext>();

// ─── API ───────────────────────────────────────────────────────────────

// Note: the concierge router is mounted at /api/concierge in index.ts,
// so paths here are relative: /tickets, not /api/tickets.
concierge.use('*', requireAuth);

concierge.post('/tickets', async (c) => {
  const user = c.get('user');
  const org = c.get('org');

  const body = (await c.req.json().catch(() => ({}))) as {
    subject?: string;
    body?: string;
  };
  const subject = (body.subject ?? '').trim().slice(0, 200);
  const ticketBody = (body.body ?? '').trim().slice(0, 5000);
  if (!subject) return c.json({ error: 'invalid_subject', message: 'Subject is required.' }, 400);
  if (!ticketBody) return c.json({ error: 'invalid_body', message: 'Body is required.' }, 400);

  const db = getDb(c.env.DB);
  const id = crypto.randomUUID().replace(/-/g, '');

  await db.insert(schema.conciergeTickets).values({
    id,
    orgId: org.id,
    userId: user.id,
    subject,
    body: ticketBody,
    status: 'open',
    createdAt: new Date(),
  });

  // Instrument: concierge_ticket_opened.
  // v0.12.23 (Pass 7) — record a `concierge_ticket_opened` trial event
  // so the health score and the "we should reach out to this user"
  // signal pick it up. Previously this was a placeholder using
  // `bid_status_changed` against the usage_events table — the wrong
  // table and the wrong type. trial_events is the home for concierge
  // events per the schema doc-comment.
  await db
    .insert(schema.trialEvents)
    .values({
      id: crypto.randomUUID().replace(/-/g, ''),
      orgId: org.id,
      type: 'concierge_ticket_opened',
      metadata: { ticketId: id, subject },
      createdAt: new Date(),
    })
    .catch((err) => {
      console.error('[concierge] failed to record trial event', id, err);
    });

  // Notify the TidySuite team via Resend. The notification goes to a
  // fixed team address (set via wrangler.toml var in week 8) or the
  // first org owner as a fallback for v1.
  const baseUrl = c.env.BETTER_AUTH_URL ?? 'https://tidyhq.app';
  const adminUrl = `${baseUrl}/app/admin/concierge`;
  const notification = conciergeNotification({
    orgName: org.name,
    firstName: user.name,
    ticketSubject: subject,
    ticketBody: ticketBody,
    ticketId: id,
    adminUrl,
  });
  await trySendEmail(c.env, {
    to: process.env.MOPHEUS_NOTIFY_EMAIL ?? user.email, // fallback to self
    subject: notification.subject,
    html: notification.html,
    text: notification.text,
    tags: [
      { name: 'type', value: 'concierge_notification' },
      { name: 'org', value: org.id },
    ],
  });

  return c.json({ id, ok: true }, 201);
});

// List tickets (admin-gated; for v1, anyone signed in can see all).
concierge.get('/tickets', async (c) => {
  const status = c.req.query('status');
  const db = getDb(c.env.DB);
  const filters = [];
  if (status) filters.push(eq(schema.conciergeTickets.status, status as 'open' | 'in_progress' | 'resolved'));

  const rows = await db
    .select()
    .from(schema.conciergeTickets)
    .where(filters.length > 0 ? and(...filters) : undefined)
    .orderBy(desc(schema.conciergeTickets.createdAt))
    .limit(200);

  return c.json({ tickets: rows });
});

// Mark a ticket resolved.
concierge.post('/tickets/:id/resolve', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  const result = await db
    .update(schema.conciergeTickets)
    .set({
      status: 'resolved',
      resolvedBy: user.id,
      resolvedAt: new Date(),
    })
    .where(eq(schema.conciergeTickets.id, id))
    .returning({ id: schema.conciergeTickets.id, orgId: schema.conciergeTickets.orgId });
  if (result.length === 0) return c.json({ error: 'not_found' }, 404);

  // v0.12.23 (Pass 7) — also write a `concierge_ticket_resolved`
  // trial event so the TidySuite team's analytics roll-up can see
  // resolution latency and the org's health score reflects the
  // positive interaction.
  const row = result[0]!;
  await db
    .insert(schema.trialEvents)
    .values({
      id: crypto.randomUUID().replace(/-/g, ''),
      orgId: row.orgId,
      type: 'concierge_ticket_resolved',
      metadata: { ticketId: id, resolvedBy: user.id },
      createdAt: new Date(),
    })
    .catch((err) => {
      console.error('[concierge] failed to record resolve event', id, err);
    });
  return c.json({ ok: true });
});

// ─── HTML pages ──────────────────────────────────────────────────────

const conciergePage = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

conciergePage.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

conciergePage.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  const body = `
    <div class="shell-narrow">
      <div class="page-head" style="margin-bottom:24px;">
        <div>
          <span class="eyebrow">Concierge</span>
          <h1 style="margin-top:8px;">Tell us what's broken.</h1>
        </div>
        <a class="btn" href="/app">← Back to Tidy</a>
      </div>
      <p style="color:var(--paper-2);margin:0 0 24px;font-size:16px;">
        We're in beta and we want to fix anything that gets in your way during the trial.
        Reply usually comes within one business day.
      </p>
      <form id="concierge-form">
        <div class="field">
          <label for="cf-subject">Subject</label>
          <input id="cf-subject" name="subject" type="text" maxlength="200" required placeholder="e.g. PDF cover subtitle won't save" />
        </div>
        <div class="field">
          <label for="cf-body">What's happening?</label>
          <textarea id="cf-body" name="body" rows="8" maxlength="5000" required placeholder="Steps to reproduce, what you expected, what you saw."></textarea>
        </div>
        <div class="submit-row">
          <button class="btn btn-primary" type="submit" id="cf-submit">Send to the team</button>
        </div>
      </form>
    </div>
    <script>
      (function () {
        var form = document.getElementById('concierge-form');
        var submit = document.getElementById('cf-submit');
        form.addEventListener('submit', async function (ev) {
          ev.preventDefault();
          submit.disabled = true;
          var oldText = submit.textContent;
          submit.textContent = 'Sending…';
          try {
            var res = await fetch('/api/concierge/tickets', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                subject: document.getElementById('cf-subject').value,
                body: document.getElementById('cf-body').value,
              }),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Sent — we\\'ll get back to you soon', 'success');
              setTimeout(function () { window.location.href = '/app'; }, 800);
            } else {
              tidyToast(data.message || data.error || 'Send failed', 'error');
              submit.disabled = false;
              submit.textContent = oldText;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            submit.disabled = false;
            submit.textContent = oldText;
          }
        });
      })();
    </script>
  `;
  return c.html(
    renderShell({
      title: 'Concierge · Tidy',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

const adminConcierge = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

adminConcierge.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

adminConcierge.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;

  const db = getDb(c.env.DB);
  const tickets = await db
    .select()
    .from(schema.conciergeTickets)
    .orderBy(desc(schema.conciergeTickets.createdAt))
    .limit(100);

  // Hydrate org names for display.
  const orgIds = Array.from(new Set(tickets.map((t) => t.orgId)));
  const orgNames: Record<string, string> = {};
  if (orgIds.length > 0) {
    const orgRows = await db
      .select({ id: schema.organizations.id, name: schema.organizations.name })
      .from(schema.organizations)
      .where(inArrayHelper(orgIds));
    for (const o of orgRows) orgNames[o.id] = o.name;
  }

  const open = tickets.filter((t) => t.status === 'open').length;
  const inProgress = tickets.filter((t) => t.status === 'in_progress').length;
  const resolved = tickets.filter((t) => t.status === 'resolved').length;

  const body = `
    <div class="shell">
      <div class="page-head" style="margin-bottom:24px;">
        <div>
          <span class="eyebrow">TidySuite admin</span>
          <h1 style="margin-top:8px;">Concierge inbox</h1>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="badge badge-ticket-open" style="padding:6px 12px;">${open} open</span>
          <span class="badge badge-ticket-progress" style="padding:6px 12px;">${inProgress} in progress</span>
          <span class="badge badge-ticket-resolved" style="padding:6px 12px;">${resolved} resolved</span>
        </div>
      </div>
      ${tickets.length === 0 ? `
        <div class="cream-card-sm" style="padding:48px 32px;">
          <h2 style="margin:0 0 8px;font-size:20px;color:var(--ink);">No tickets yet</h2>
          <p style="margin:0;color:rgba(36,21,56,0.7);font-size:15px;">Trial users will land here when they open Concierge tickets.</p>
        </div>
      ` : `
        <div class="cream-card" style="padding:24px 28px;">
          <table class="table" style="background:transparent;">
            <thead>
              <tr>
                <th>Status</th>
                <th>Subject</th>
                <th>Org</th>
                <th>Opened</th>
                <th><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              ${tickets.map((t) => `
                <tr>
                <td><span class="badge badge-ticket-${t.status === 'open' ? 'open' : t.status === 'in_progress' ? 'progress' : 'resolved'}">${t.status.replace('_', ' ')}</span></td>
                <td><a href="/app/admin/concierge/${escape(t.id)}" style="font-weight:500;">${escape(t.subject)}</a></td>
                <td>${escape(orgNames[t.orgId] ?? t.orgId.slice(0, 8))}</td>
                <td class="mono">${t.createdAt instanceof Date ? t.createdAt.toLocaleString() : new Date(t.createdAt).toLocaleString()}</td>
                <td>${t.status !== 'resolved' ? `<button class="btn btn-sm" data-action="resolve" data-ticket-id="${escape(t.id)}">Mark resolved</button>` : '<span style="color:rgba(36,21,56,0.6);font-size:12px;">resolved</span>'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        </div>
      `}
    </div>
    <script>
      (function () {
        document.querySelectorAll('[data-action="resolve"]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var id = btn.getAttribute('data-ticket-id');
            btn.disabled = true;
            try {
              var res = await fetch('/api/concierge/tickets/' + id + '/resolve', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: '{}',
              });
              if (res.ok) {
                tidyToast('Resolved', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                tidyToast('Resolve failed', 'error');
                btn.disabled = false;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              btn.disabled = false;
            }
          });
        });
      })();
    </script>
  `;
  return c.html(
    renderShell({
      title: 'Concierge · Tidy admin',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// Lazy helper since drizzle's inArray import adds noise above.
import { inArray } from 'drizzle-orm';
function inArrayHelper(ids: string[]) {
  return inArray(schema.organizations.id, ids);
}

export { concierge, conciergePage, adminConcierge };
