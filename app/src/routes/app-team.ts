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
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Workspace</span>
          <h1 style="margin-top:8px;">Team</h1>
          <p class="lede" style="margin-top:8px;max-width:620px;">Invite teammates to ${escape(org.name)}. Owners can manage members and org settings. Admins can invite and remove members. Members can build bids.</p>
        </div>
      </div>

      ${isOwnerOrAdmin ? `
      <div class="card" style="margin-top:32px;">
        <h2 style="margin:0 0 12px;font-size:18px;">Invite a teammate</h2>
        <form id="invite-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
          <div class="field" style="flex:1;min-width:220px;">
            <label for="invite-email">Email</label>
            <input id="invite-email" type="email" required placeholder="teammate@company.com" />
          </div>
          <div class="field" style="width:140px;">
            <label for="invite-role">Role</label>
            <select id="invite-role">
              <option value="member" selected>Member</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          <button class="btn btn-primary" type="submit" id="invite-submit">Send invite</button>
          <span class="field-hint" id="invite-status" style="margin-left:8px;"></span>
        </form>
      </div>
      ` : `
      <div class="card" style="margin-top:32px;">
        <p class="lede" style="margin:0;color:var(--paper-3);">Only owners and admins can invite teammates. Ask your owner to add someone.</p>
      </div>
      `}

      <div class="card" style="margin-top:32px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">Members <span class="muted">(${members.length})</span></h2>
          ${searchForm(qs, '/app/team', { placeholder: 'Search members or invites…' })}
        </div>
        <table class="table" id="members-table">
          <thead>
            <tr>
              ${sortTh('name', 'Person', sort, dir, qs, [], 'left', '/app/team')}
              ${sortTh('role', 'Role', sort, dir, qs, [], 'left', '/app/team').replace(/<th /, '<th style="width:140px;" ')}
              ${sortTh('joined', 'Joined', sort, dir, qs, NUMERIC_TEAM_FIELDS, 'left', '/app/team').replace(/<th /, '<th style="width:120px;" ')}
              <th style="width:120px;text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>${membersRows}</tbody>
        </table>
      </div>

      <div class="card" style="margin-top:24px;">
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

      <div class="footer">
        <div>Tidy v0.8 · <a href="/">marketing site</a></div>
      </div>
    </div>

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

        // ---- Role change (PATCH) ----
        document.querySelectorAll('.role-select').forEach(function (sel) {
          sel.addEventListener('change', async function () {
            if (!isOwner) return;
            var targetUserId = sel.getAttribute('data-user-id');
            var newRole = sel.value;
            var oldRole = sel.getAttribute('data-old-role') || sel.value;
            if (!confirm('Change role to ' + newRole + '?')) {
              sel.value = oldRole;
              return;
            }
            sel.setAttribute('data-old-role', newRole);
            try {
              var res = await fetch('/api/orgs/' + orgId + '/members/' + targetUserId + '/role', {
                method: 'PATCH', credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ role: newRole })
              });
              var data = await res.json();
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
          });
        });

        // ---- Remove member (DELETE) ----
        document.querySelectorAll('.btn-remove-member').forEach(function (btn) {
          if (btn.disabled) return;
          btn.addEventListener('click', async function () {
            var targetUserId = btn.getAttribute('data-user-id');
            var name = btn.getAttribute('data-user-name') || 'this member';
            if (targetUserId === meId) {
              toast('You cannot remove yourself. Ask another owner.', 'error');
              return;
            }
            if (!confirm('Remove ' + name + ' from this org? They will lose access immediately.')) return;
            btn.disabled = true;
            try {
              var res = await fetch('/api/orgs/' + orgId + '/members/' + targetUserId, {
                method: 'DELETE', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              var data = await res.json();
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
    topnav: TOPNAV.map((n) => ({ ...n, active: n.href === '/app/team' })),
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
