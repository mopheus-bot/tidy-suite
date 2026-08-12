/**
 * /app/team — list members + pending invites, send new invites, change roles.
 *
 * v0.8 (week 10+). Renders server-side. Mutations go through the API.
 *
 *   GET /api/orgs/:id/members             — list members
 *   GET /api/orgs/:id/invites             — list pending invites
 *   POST /api/orgs/:id/invites            — create + send invite (owner/admin)
 *   DELETE /api/orgs/:id/invites/:id     — cancel invite (owner/admin)
 *   PATCH /api/orgs/:id/members/:userId/role — change role (owner only)
 *   DELETE /api/orgs/:id/members/:userId  — remove member (owner only)
 *
 * Role semantics live in src/lib/auth-middleware.ts (Role + hasRoleAtLeast).
 * The page also re-checks role on the client (hides the action buttons the
 * caller isn't authorized for) but the server is the source of truth.
 */
import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
  APP_TOPNAV,
  renderTabSubnav,
} from '../lib/page';
import { readSort, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';
import { loadUserOrgs, getTrialState, type AppContext } from '../lib/auth-middleware';

const app = new Hono<{ Bindings: AppContext['Bindings']; Variables: { user: SessionUser | null } }>();

// Resolve the session (if any) on every /app/* request.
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

const TOPNAV = APP_TOPNAV;

type TeamSortField = 'name' | 'role' | 'joined';
const TEAM_SORT_FIELDS = ['name', 'role', 'joined'] as const;
const NUMERIC_TEAM_FIELDS: readonly TeamSortField[] = ['joined'];
const DEFAULT_TEAM_SORT: readonly [TeamSortField, SortDir] = ['name', 'asc'];

function formatDate(isoOrEpoch: number | string | null | undefined): string {
  if (!isoOrEpoch) return '—';
  const d = typeof isoOrEpoch === 'number' ? new Date(isoOrEpoch) : new Date(isoOrEpoch);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderTeamPage(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: 'owner' | 'admin' | 'member' };
  orgs: OrgSummary[];
  currentPath: string;
  members: Array<{
    id: string;
    userId: string;
    role: 'owner' | 'admin' | 'member';
    user: { name: string; email: string } | null;
    acceptedAt: string | null;
  }>;
  invites: Array<{
    id: string;
    email: string;
    role: 'owner' | 'admin' | 'member';
    expiresAt: string;
  }>;
  sort: TeamSortField;
  dir: SortDir;
  qs: URLSearchParams;
  trial?: import('../lib/page').TrialState;
}): string {
  const { user, org, members, invites, sort, dir, qs } = opts;
  const isOwner = org.role === 'owner';
  const isOwnerOrAdmin = org.role === 'owner' || org.role === 'admin';

  const membersRows = members.map((m) => {
    const isSelf = m.userId === user.id;
    const isLastOwner = m.role === 'owner' && members.filter((x) => x.role === 'owner').length === 1;
    return `
      <tr data-member-id="${escapeAttr(m.id)}" data-user-id="${escapeAttr(m.userId)}">
        <td>
          <div style="font-weight:500;">${escape(m.user?.name ?? '(unknown)')}${isSelf ? ' <span class="muted">(you)</span>' : ''}</div>
          <div class="muted mono" style="font-size:12px;">${escape(m.user?.email ?? '')}</div>
        </td>
        <td>
          <select class="role-select" data-user-id="${escapeAttr(m.userId)}" ${!isOwner ? 'disabled' : ''}>
            <option value="owner" ${m.role === 'owner' ? 'selected' : ''}>Owner</option>
            <option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Admin</option>
            <option value="member" ${m.role === 'member' ? 'selected' : ''}>Member</option>
          </select>
        </td>
        <td class="muted">${m.acceptedAt ? formatDate(m.acceptedAt) : '—'}</td>
        <td style="text-align:right;">
          <button class="btn-ghost btn-remove-member" data-user-id="${escapeAttr(m.userId)}" data-user-name="${escapeAttr(m.user?.name ?? '')}" ${!isOwner || isLastOwner ? 'disabled' : ''} title="${isLastOwner ? 'Cannot remove the last owner' : 'Remove this member'}">Remove</button>
        </td>
      </tr>`;
  }).join('');

  const invitesRows = invites.length === 0
    ? `<tr><td colspan="4" class="muted" style="text-align:center;padding:24px;">No pending invites.</td></tr>`
    : invites.map((i) => `
      <tr data-invite-id="${escapeAttr(i.id)}">
        <td><div class="mono" style="font-size:13px;">${escape(i.email)}</div></td>
        <td><span class="pill">${escape(i.role)}</span></td>
        <td class="muted">${formatDate(i.expiresAt)}</td>
        <td style="text-align:right;">
          <button class="btn-ghost btn-copy-invite" data-invite-email="${escapeAttr(i.email)}">Copy link</button>
          ${isOwnerOrAdmin ? `<button class="btn-ghost btn-cancel-invite" data-invite-id="${escapeAttr(i.id)}" style="color:var(--danger);margin-left:6px;">Cancel</button>` : ''}
        </td>
      </tr>`).join('');

  const body = `
    <div class="shell team-shell">
      <div class="page-head" style="margin-bottom:8px;">
        <div>
          <span class="eyebrow">Workspace</span>
          <h1 style="margin-top:8px;">Team</h1>
        </div>
        <div class="action-bar">
          <a class="btn btn-ghost" href="/app/org-settings" title="Org name + email FROM address">Org settings</a>
        </div>
      </div>

      ${renderTabSubnav('/app/team', [
        { href: '/app/team', label: 'Members' },
        { href: '/app/team/schedule', label: 'Schedule' },
        { href: '/app/team/timesheet', label: 'Timesheet' },
      ])}

      <div class="team-card-wrap">
        <div class="team-card">
          <div class="team-section">
            <div class="team-section-head">
              <h2 style="margin:0;font-size:18px;">Team members <span class="muted">(${members.length})</span></h2>
              <p class="team-section-hint">${members.length === 1 ? 'Just you for now. Invite a teammate to get started.' : 'Click a role to change it. Owners have full access; admins can manage bids and invoices.'}</p>
            </div>
            <ul class="team-members" id="team-members" aria-label="Team members">
              ${members.map((m, i) => {
                const isSelf = m.userId === user.id;
                const isLastOwner = m.role === 'owner' && members.filter((x) => x.role === 'owner').length === 1;
                const initial = (m.user?.name ?? '?').trim().charAt(0).toUpperCase();
                const canRemove = isOwner && !isLastOwner && !isSelf;
                return `
              <li class="team-row" data-member-id="${escapeAttr(m.id)}" data-user-id="${escapeAttr(m.userId)}">
                <span class="team-avatar" aria-hidden="true">${escape(initial)}</span>
                <span class="team-name">${escape(m.user?.name ?? '(unknown)')}${isSelf ? ' <span class="team-self">you</span>' : ''}</span>
                <span class="team-role-pill${isOwner ? ' team-role-editable' : ''}"${isOwner ? ' data-user-id="' + escapeAttr(m.userId) + '" data-current-role="' + escapeAttr(m.role) + '" title="Click to change role"' : ''}>${escape(m.role)}</span>
                <span class="team-email">${escape(m.user?.email ?? '')}</span>
                ${canRemove ? `<button class="team-remove" data-user-id="${escapeAttr(m.userId)}" data-user-name="${escapeAttr(m.user?.name ?? '')}" title="Remove ${escapeAttr(m.user?.name ?? '')}" aria-label="Remove">×</button>` : '<span class="team-row-spacer"></span>'}
              </li>`;
              }).join('')}
            </ul>
          </div>

          ${isOwnerOrAdmin ? `
          <div class="team-section team-section-invite">
            <div class="team-section-head">
              <h2 style="margin:0;font-size:18px;">Invite a teammate</h2>
              <p class="team-section-hint">They'll get an email with a sign-up link valid for 7 days. They join under your active organization.</p>
            </div>
            <form id="invite-form" class="team-invite-form">
              <div class="team-invite-inputs">
                <div class="team-field">
                  <input id="invite-email" type="email" required placeholder="teammate@company.com" autocomplete="off" />
                </div>
                <div class="team-field team-field-role">
                  <select id="invite-role" aria-label="Role">
                    <option value="member" selected>Member</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
              </div>
              <div class="team-invite-action">
                <span class="field-hint" id="invite-status"></span>
                <button class="btn-amber" type="submit" id="invite-submit">Invite Member</button>
              </div>
            </form>
          </div>
          ` : `
          <div class="team-section team-section-invite">
            <p class="team-no-invite">Only owners and admins can invite teammates. Ask your owner to add someone.</p>
          </div>
          `}
        </div>
      </div>

      ${invites.length > 0 ? `
      <div class="cream-card-sm" style="margin-top:24px;">
        <h2 style="margin:0 0 12px;font-size:18px;">Pending invites <span class="muted">(${invites.length})</span></h2>
        <table class="table" id="invites-table">
          <thead>
            <tr>
              ${sortTh('name', 'Email', sort, dir, qs, [], 'left', '/app/team')}
              ${sortTh('role', 'Role', sort, dir, qs, [], 'left', '/app/team').replace(/<th /, '<th style="width:100px;" ')}
              ${sortTh('joined', 'Expires', sort, dir, qs, NUMERIC_TEAM_FIELDS, 'left', '/app/team').replace(/<th /, '<th style="width:140px;" ')}
              <th style="width:180px;text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>${invitesRows}</tbody>
        </table>
      </div>
      ` : ''}
    </div>

    <style>
      .team-shell { max-width: 720px; margin: 0 auto; }
      .team-card-wrap {
        display: flex; justify-content: center;
        padding: 32px 0;
      }
      .team-card {
        position: relative;
        width: 100%;
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 20px;
        padding: 36px 40px;
        box-shadow:
          0 0 90px 24px rgba(167, 139, 250, 0.4),
          0 24px 64px rgba(0, 0, 0, 0.55);
        display: flex; flex-direction: column;
      }
      .team-members {
        list-style: none; padding: 0; margin: 0;
      }
      .team-row {
        display: grid;
        grid-template-columns: 44px 1.4fr 0.9fr 1.6fr 24px;
        align-items: center;
        gap: 16px;
        padding: 18px 0;
        border-bottom: 1px solid rgba(0, 0, 0, 0.1);
      }
      .team-row:last-child { border-bottom: 0; }
      .team-avatar {
        width: 40px; height: 40px;
        background: rgba(167, 139, 250, 0.22);
        color: #5a2ca0;
        border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        font-weight: 600; font-size: 15px;
        box-shadow:
          inset 0 -2px 4px rgba(0, 0, 0, 0.08),
          inset 0 2px 3px rgba(255, 255, 255, 0.6);
        flex-shrink: 0;
      }
      .team-name {
        font-size: 17px; font-weight: 500; color: var(--ink);
        font-family: 'Inter', system-ui, sans-serif;
      }
      .team-self { color: rgba(0, 0, 0, 0.4); font-size: 13px; font-weight: 400; }
      .team-role-pill {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 6px 14px;
        background: rgba(167, 139, 250, 0.22);
        color: #5a2ca0;
        border-radius: 999px;
        font-size: 14px; font-weight: 500;
        width: fit-content;
        text-transform: capitalize;
      }
      .team-role-pill.team-role-editable {
        cursor: pointer;
        transition: background 150ms ease;
      }
      .team-role-pill.team-role-editable:hover {
        background: rgba(167, 139, 250, 0.4);
      }
      .team-row-spacer { width: 24px; }
      .team-remove {
        background: transparent;
        border: 0;
        color: rgba(0, 0, 0, 0.35);
        font-size: 20px; line-height: 1;
        width: 24px; height: 24px;
        border-radius: 50%;
        cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        transition: background 150ms ease, color 150ms ease;
        font-family: inherit;
      }
      .team-remove:hover { background: rgba(199, 90, 60, 0.15); color: var(--danger); }
      .team-role-select {
        padding: 4px 8px;
        background: rgba(255, 255, 255, 0.85);
        border: 1px solid rgba(0, 0, 0, 0.2);
        border-radius: 999px;
        color: #5a2ca0;
        font-size: 14px; font-weight: 500;
        font-family: inherit;
        outline: none;
        text-transform: capitalize;
      }
      .team-email {
        font-size: 15px; color: var(--ink); opacity: 0.85;
        font-family: 'Inter', system-ui, sans-serif;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .team-section + .team-section { margin-top: 24px; padding-top: 24px; border-top: 1px solid rgba(0, 0, 0, 0.1); }
      .team-section-head { margin-bottom: 14px; }
      .team-section-head h2 { font-family: 'Fraunces', Georgia, serif; color: var(--ink); }
      .team-section-hint { margin: 6px 0 0; font-size: 13px; color: rgba(0, 0, 0, 0.6); }
      .team-invite-form {
        display: flex; flex-direction: column; gap: 16px;
      }
      .team-invite-inputs {
        display: flex; gap: 12px;
      }
      .team-field { flex: 1; min-width: 0; }
      .team-field-role { flex: 0 0 140px; }
      .team-field input,
      .team-field select {
        width: 100%;
        background: rgba(255, 255, 255, 0.6);
        border: 1px solid rgba(0, 0, 0, 0.12);
        border-radius: 8px;
        padding: 10px 14px;
        color: var(--ink);
        font-size: 15px;
        font-family: inherit;
        outline: none;
      }
      .team-field input:focus,
      .team-field select:focus {
        border-color: #5a2ca0;
        background: rgba(255, 255, 255, 0.85);
      }
      .team-invite-action {
        display: flex; align-items: center; justify-content: flex-end; gap: 16px;
      }
      .team-invite-action .field-hint { color: rgba(0, 0, 0, 0.55); font-size: 14px; }
      .btn-amber {
        background: linear-gradient(
          180deg,
          color-mix(in srgb, #E8B847 85%, transparent) 0%,
          color-mix(in srgb, #E8B847 65%, transparent) 100%
        );
        color: var(--ink);
        border: 1px solid color-mix(in srgb, #E8B847 60%, transparent);
        border-radius: 14px;
        padding: 10px 22px;
        font-weight: 600; font-size: 15px;
        font-family: inherit;
        cursor: pointer;
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.25),
          inset 0 -1px 0 rgba(0, 0, 0, 0.15),
          0 8px 20px rgba(0, 0, 0, 0.3),
          0 2px 4px rgba(0, 0, 0, 0.18);
        backdrop-filter: blur(12px) saturate(140%);
        -webkit-backdrop-filter: blur(12px) saturate(140%);
        text-shadow: 0 1px 2px rgba(255, 255, 255, 0.15);
        transition: transform 200ms ease, box-shadow 200ms ease;
      }
      .btn-amber:hover {
        transform: translateY(-1px);
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.32),
          inset 0 -1px 0 rgba(0, 0, 0, 0.18),
          0 10px 24px rgba(0, 0, 0, 0.36),
          0 3px 6px rgba(0, 0, 0, 0.22);
      }
      .btn-amber:disabled { opacity: 0.55; cursor: not-allowed; transform: none; }
      .team-no-invite {
        margin: 24px 0 0;
        padding: 16px 0 0;
        border-top: 1px solid rgba(0, 0, 0, 0.1);
        color: rgba(0, 0, 0, 0.55);
        font-size: 14px;
        text-align: center;
      }
    </style>

    <script>
      (function () {
        var orgId = ${JSON.stringify(org.id)};
        var isOwner = ${JSON.stringify(isOwner)};
        var isOwnerOrAdmin = ${JSON.stringify(isOwnerOrAdmin)};
        var meId = ${JSON.stringify(user.id)};

        function toast(msg, kind) {
          if (window.tidyToast) {
            window.tidyToast(msg, kind || 'info');
          }
        }

        // ---- Invite form ----
        var inviteForm = document.getElementById('invite-form');
        if (inviteForm) {
          inviteForm.addEventListener('submit', async function (e) {
            e.preventDefault();
            var btn = document.getElementById('invite-submit');
            var status = document.getElementById('invite-status');
            var email = document.getElementById('invite-email').value.trim();
            var role = document.getElementById('invite-role').value;
            if (!email) return;
            btn.disabled = true;
            var oldText = btn.textContent;
            btn.textContent = 'Sending…';
            status.textContent = '';
            try {
              var res = await fetch('/api/orgs/' + orgId + '/invites', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ email: email, role: role })
              });
              var data = await res.json();
              if (res.ok) {
                toast('Invite sent to ' + email, 'success');
                status.textContent = 'Sent ✓';
                inviteForm.reset();
                setTimeout(function () { window.location.reload(); }, 600);
              } else {
                toast(data.message || data.error || 'Failed', 'error');
                status.textContent = data.message || data.error || 'Failed';
              }
            } catch (err) {
              toast('Network error', 'error');
            } finally {
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        }

        // ---- Role change — click role pill in the card to convert to a select ----
        document.addEventListener('click', function (e) {
          var pill = e.target.closest('.team-role-editable');
          if (!pill) return;
          if (pill.querySelector('select')) return; // already editing
          var userId = pill.getAttribute('data-user-id');
          var current = pill.getAttribute('data-current-role');
          var sel = document.createElement('select');
          sel.className = 'team-role-select';
          sel.setAttribute('data-user-id', userId);
          sel.setAttribute('data-old-role', current);
          ['owner', 'admin', 'member'].forEach(function (r) {
            var opt = document.createElement('option');
            opt.value = r; opt.textContent = r.charAt(0).toUpperCase() + r.slice(1);
            if (r === current) opt.selected = true;
            sel.appendChild(opt);
          });
          pill.replaceWith(sel);
          sel.focus();
          sel.addEventListener('change', async function () { await changeRole(sel); });
          sel.addEventListener('blur', function () {
            // If still a select (no change happened), revert to pill.
            if (sel.parentNode) {
              var newPill = document.createElement('span');
              newPill.className = 'team-role-pill team-role-editable';
              newPill.setAttribute('data-user-id', userId);
              newPill.setAttribute('data-current-role', sel.value);
              newPill.textContent = sel.value;
              sel.replaceWith(newPill);
            }
          });
        });

        async function changeRole(sel) {
          if (!isOwner) return;
          var targetUserId = sel.getAttribute('data-user-id');
          var newRole = sel.value;
          var oldRole = sel.getAttribute('data-old-role') || sel.value;
          if (newRole === oldRole) return;
          if (!confirm('Change role to ' + newRole + '?')) {
            sel.value = oldRole;
            return;
          }
          try {
            var res = await fetch('/api/orgs/' + orgId + '/members/' + targetUserId + '/role', {
              method: 'PATCH', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ role: newRole })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              toast('Role updated', 'success');
              setTimeout(function () { window.location.reload(); }, 400);
            } else {
              toast(data.message || 'Failed', 'error');
              sel.value = oldRole;
            }
          } catch (err) {
            toast('Network error', 'error');
            sel.value = oldRole;
          }
        }

        // ---- Remove member — small × on each card row (owners only) ----
        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('.team-remove');
          if (!btn) return;
          var targetUserId = btn.getAttribute('data-user-id');
          var name = btn.getAttribute('data-user-name') || 'this member';
          if (targetUserId === meId) { toast('You cannot remove yourself. Ask another owner.', 'error'); return; }
          if (!confirm('Remove ' + name + ' from this org? They will lose access immediately.')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/orgs/' + orgId + '/members/' + targetUserId, {
              method: 'DELETE', credentials: 'include',
              headers: { 'content-type': 'application/json' }
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              toast('Member removed', 'success');
              setTimeout(function () { window.location.reload(); }, 400);
            } else {
              toast(data.message || 'Failed', 'error');
              btn.disabled = false;
            }
          } catch (err) {
            toast('Network error', 'error');
            btn.disabled = false;
          }
        });

        // ---- Cancel invite (DELETE) ----
        document.querySelectorAll('.btn-cancel-invite').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var inviteId = btn.getAttribute('data-invite-id');
            if (!confirm('Cancel this invite?')) return;
            btn.disabled = true;
            try {
              var res = await fetch('/api/orgs/' + orgId + '/invites/' + inviteId, {
                method: 'DELETE', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              if (res.ok) {
                toast('Invite cancelled', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                var data = await res.json().catch(function () { return {}; });
                toast(data.message || 'Failed', 'error');
                btn.disabled = false;
              }
            } catch (err) {
              toast('Network error', 'error');
              btn.disabled = false;
            }
          });
        });

        // ---- Copy invite link ----
        document.querySelectorAll('.btn-copy-invite').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            // We don't have the token client-side (the API doesn't return
            // it after creation for security — it was in the POST
            // response only). Surface a hint instead.
            toast('Ask the inviter to resend the email — the link includes a one-time token.', 'info');
          });
        });
      })();
    </script>
  `;
  return renderShell({
    title: `Team · ${org.name}`,
    body,
    env: 'signed-in',
    user,
    topnav: APP_TOPNAV,
    currentPath: opts.currentPath,
    orgs: opts.orgs,
    trial: opts.trial,
  });
}

app.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);

  // Members — left-join user so we can render email + name.
  const memberRows = await db
    .select({
      m: schema.members,
      u: schema.user,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, org.id))
    .orderBy(asc(schema.members.createdAt));

  let members = memberRows.map((r) => ({
    id: r.m.id,
    userId: r.m.userId,
    role: r.m.role,
    user: r.u ? { name: r.u.name, email: r.u.email } : null,
    acceptedAt: r.m.acceptedAt
      ? r.m.acceptedAt instanceof Date
        ? r.m.acceptedAt.toISOString()
        : String(r.m.acceptedAt)
      : null,
  }));

  // Pending invites (unaccepted, not expired).
  const now = Date.now();
  const allInvites = await db
    .select()
    .from(schema.orgInvites)
    .where(eq(schema.orgInvites.orgId, org.id))
    .orderBy(asc(schema.orgInvites.createdAt));
  let invites = allInvites
    .filter((i) => {
      if (i.acceptedAt) return false;
      const exp = i.expiresAt instanceof Date ? i.expiresAt.getTime() : i.expiresAt;
      return exp > now;
    })
    .map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt instanceof Date ? i.expiresAt.toISOString() : String(i.expiresAt),
    }));

  // Apply search (q) and sort to both lists in-memory — these are
  // small lists (typically <20 people per org) so client-side-style
  // filtering is fine and avoids round-tripping for every keystroke.
  const qs = new URL(c.req.url).searchParams;
  const q = (qs.get('q') ?? '').trim().slice(0, 200);
  if (q) {
    const ql = q.toLowerCase();
    members = members.filter((m) =>
      m.user?.name?.toLowerCase().includes(ql) ||
      m.user?.email?.toLowerCase().includes(ql) ||
      m.role.toLowerCase().includes(ql)
    );
    invites = invites.filter((i) =>
      i.email.toLowerCase().includes(ql) || i.role.toLowerCase().includes(ql)
    );
  }

  // In-memory sort. Single sort key shared by both tables; "name" sorts
  // members by display name and invites by email (both ascending), "role"
  // sorts by role alphabetically, and "joined" sorts members by acceptedAt
  // and invites by expiresAt (DESC by default — most recent members
  // first, most-imminent-to-expire invites first).
  const { sort, dir } = readSort<TeamSortField>(qs, TEAM_SORT_FIELDS, DEFAULT_TEAM_SORT);
  const mult = dir === 'asc' ? 1 : -1;
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  const memberName = (m: typeof members[number]) => (m.user?.name ?? '').toLowerCase();
  const memberKey = (m: typeof members[number]): string | number => {
    if (sort === 'name') return memberName(m);
    if (sort === 'role') return m.role;
    // joined
    return m.acceptedAt ? new Date(m.acceptedAt).getTime() : 0;
  };
  const inviteKey = (i: typeof invites[number]): string | number => {
    if (sort === 'name') return i.email.toLowerCase();
    if (sort === 'role') return i.role;
    // joined → for invites, "joined" maps to expiresAt (most-imminent first
    // by default; user can flip to ASC for farthest-out).
    return new Date(i.expiresAt).getTime();
  };
  members = [...members].sort((a, b) => {
    const ka = memberKey(a); const kb = memberKey(b);
    if (typeof ka === 'number' && typeof kb === 'number') return (ka - kb) * mult;
    return collator.compare(String(ka), String(kb)) * mult;
  });
  invites = [...invites].sort((a, b) => {
    const ka = inviteKey(a); const kb = inviteKey(b);
    if (typeof ka === 'number' && typeof kb === 'number') return (ka - kb) * mult;
    return collator.compare(String(ka), String(kb)) * mult;
  });

  return c.html(
    renderTeamPage({
      user,
      org,
      orgs,
      currentPath: c.req.path,
      members,
      invites,
      sort,
      dir,
      qs,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default app;
