/**
 * /app/team/roster — list members + pending invites, send new invites, change roles.
 *
 * v0.8 (week 10+). Originally mounted at /app/team. IA-V3 PR-B (2026-08-14)
 * moved the V2 team page to /app/team/roster and replaced /app/team
 * with the new Team Overview (see app-team-overview.ts). The
 * V2→V3 redirect for /app/team → /app/team/roster ships in
 * app/src/index.ts (NAV-RESTRUCTURE redirect block).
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
import { escape, renderShell, type SessionUser, type OrgSummary,  } from '../lib/page';
import { readSort, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';
import { loadUserOrgs, getTrialState, type AppContext, type Role } from '../lib/auth-middleware';
import {
  renderEntityPopup,
  renderEntityFieldRow,
  renderEntityNameField,
  renderEntitySelectRow,
  entityPopupCss,
  entityPopupScript,
} from '../lib/entity-popup';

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
  org: { id: string; name: string; role: Role };
  orgs: OrgSummary[];
  currentPath: string;
  members: Array<{
    id: string;
    userId: string;
    role: Role;
    type?: 'office' | 'crew';
    user: { name: string; email: string } | null;
    acceptedAt: string | null;
    crew?: { id: string; name: string; color: string | null } | null;
  }>;
  invites: Array<{
    id: string;
    email: string;
    role: Role;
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
    // v2 M2+ H0 (RBAC refactor, 2026-08-15) — the inline <select>
    // was a 3-role list (owner/admin/member). With 7 roles, the
    // dropdown became unreadable. The new pattern is a "Change
    // role" button that opens a modal showing the 7 roles with
    // descriptions. Owner-only. Gated by 'members.update_role'.
    return `
      <tr data-member-id="${escapeAttr(m.id)}" data-user-id="${escapeAttr(m.userId)}">
        <td>
          <div style="font-weight:500;">${escape(m.user?.name ?? '(unknown)')}${isSelf ? ' <span class="muted">(you)</span>' : ''}</div>
          <div class="muted mono" style="font-size:12px;">${escape(m.user?.email ?? '')}</div>
        </td>
        <td>
          <span class="role-chip role-chip-${escape(m.role)}" data-member-role-chip>${escape(m.role)}</span>
        </td>
        <td class="muted">${m.acceptedAt ? formatDate(m.acceptedAt) : '—'}</td>
        <td style="text-align:right;">
          <button class="btn-ghost btn-change-role" data-user-id="${escapeAttr(m.userId)}" data-user-name="${escapeAttr(m.user?.name ?? '')}" data-current-role="${escape(m.role)}" ${!isOwner ? 'disabled' : ''}>Change role</button>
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

      <div class="cream-section" style="margin-top:24px;">
        <div class="cream-card-sm" style="margin-bottom:16px;">
          <div class="filter-bar">
            <h2 style="margin:0;font-size:18px;">Team members <span class="muted">(${members.length})</span></h2>
            ${isOwnerOrAdmin ? `<a class="btn btn-primary" href="#" data-entity-new="invite">+ Invite teammate</a>` : ''}
          </div>
          ${members.length === 0
            ? `<p class="muted" style="padding:24px 0;text-align:center;">No team members yet.</p>`
            : `<p class="muted" style="margin:4px 0 12px;font-size:13px;">Click a member to see their details, change their role, or remove them.</p>
          <ul class="team-member-list" id="team-member-list" aria-label="Team members">
            ${members.map((m) => {
              const isSelf = m.userId === user.id;
              const isLastOwner = m.role === 'owner' && members.filter((x) => x.role === 'owner').length === 1;
              const initial = (m.user?.name ?? '?').trim().charAt(0).toUpperCase();
              const canRemove = isOwner && !isLastOwner && !isSelf;
              return `
              <li class="team-member-card" data-entity-card="member"
                  data-entity-id="${escapeAttr(m.userId)}"
                  data-entity-orgId="${escapeAttr(org.id)}"
                  data-entity-name="${escapeAttr(m.user?.name ?? '(unknown)')}"
                  data-entity-email="${escapeAttr(m.user?.email ?? '')}"
                  data-entity-role="${escapeAttr(m.role)}"
                  data-entity-acceptedAt="${m.acceptedAt ?? ''}"
                  data-entity-isSelf="${isSelf ? '1' : '0'}"
                  data-entity-isLastOwner="${isLastOwner ? '1' : '0'}"
                  data-entity-canRemove="${canRemove ? '1' : '0'}">
                <span class="team-avatar" aria-hidden="true">${escape(initial)}</span>
                <div class="team-member-info">
                  <div class="team-member-name">${escape(m.user?.name ?? '(unknown)')}${isSelf ? ' <span class="team-self">you</span>' : ''}</div>
                  <div class="team-member-email">${escape(m.user?.email ?? '')}</div>
                  ${m.type === 'crew' ? (m.crew
                    ? `<a class="team-member-crew-chip" href="/app/team/crews?crew=${encodeURIComponent(m.crew.id)}" title="Open crew in /app/team/crews">
                        <span class="team-member-crew-color" style="background:${escapeAttr(m.crew.color || '#663399')};"></span>
                        On: ${escape(m.crew.name)}
                      </a>`
                    : `<span class="team-member-crew-chip team-member-crew-chip-none">Not in a crew</span>`
                  ) : ''}
                </div>
                <span class="team-role-pill team-role-${escapeAttr(m.role)}">${escape(m.role)}</span>
                <button type="button" class="team-card-link" aria-label="View ${escapeAttr(m.user?.name ?? 'member')}"></button>
              </li>`;
            }).join('')}
          </ul>`}
        </div>

        ${invites.length > 0 ? `
        <div class="cream-card-sm">
          <h2 style="margin:0 0 12px;font-size:18px;">Pending invites <span class="muted">(${invites.length})</span></h2>
          <ul class="team-invite-list" id="team-invite-list" aria-label="Pending invites">
            ${invites.map((i) => {
              const expiresMs = typeof i.expiresAt === 'number' ? i.expiresAt : (i.expiresAt ? new Date(i.expiresAt as string).getTime() : 0);
              return `
              <li class="team-invite-card" data-entity-card="invite"
                  data-entity-id="${escapeAttr(i.id)}"
                  data-entity-orgId="${escapeAttr(org.id)}"
                  data-entity-email="${escapeAttr(i.email)}"
                  data-entity-role="${escapeAttr(i.role)}"
                  data-entity-expiresAt="${expiresMs}">
                <span class="team-avatar team-avatar-invite" aria-hidden="true">✉</span>
                <div class="team-member-info">
                  <div class="team-member-name mono">${escape(i.email)}</div>
                  <div class="team-member-email">expires ${escape(formatDate(i.expiresAt))}</div>
                </div>
                <span class="team-role-pill team-role-${escapeAttr(i.role)}">${escape(i.role)}</span>
                <button type="button" class="team-card-link" aria-label="View invite for ${escapeAttr(i.email)}"></button>
              </li>`;
            }).join('')}
          </ul>
        </div>
        ` : ''}
      </div>
    </div>

    <style>
      .team-member-list, .team-invite-list { list-style: none; padding: 0; margin: 0; }
      .team-member-card, .team-invite-card {
        position: relative;
        display: grid;
        grid-template-columns: 44px 1fr auto;
        align-items: center;
        gap: 16px;
        padding: 14px 12px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
        cursor: pointer;
        transition: background 150ms ease;
      }
      .team-member-card:last-child, .team-invite-card:last-child { border-bottom: 0; }
      .team-member-card:hover, .team-invite-card:hover { background: rgba(102, 51, 153, 0.04); }
      .team-card-link {
        position: absolute; inset: 0;
        background: transparent;
        border: 0;
        cursor: pointer;
        opacity: 0;
        z-index: 1;
      }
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
      .team-avatar-invite { background: rgba(232, 184, 71, 0.2); color: #8b6914; font-size: 18px; }
      .team-member-name {
        font-size: 15px; font-weight: 500; color: var(--ink);
        font-family: 'Inter', system-ui, sans-serif;
      }
      .team-self { /* v0.12.23 (Pass 8 a11y) — was rgba(0,0,0,0.4), 2.81:1 on the cream team-member card. Bump to 0.6 for 5.5:1. */ color: #4a4458; font-size: 13px; font-weight: 400; }
      .team-member-email {
        font-size: 13px; color: #4a4458;
        margin-top: 2px;
        font-family: 'Inter', system-ui, sans-serif;
      }
      /* v2 M1 PR3 (2026-08-14) — per-member crew chip (Q4.5).
       * Shows below the email for crew-type members only.
       * Active crew: a clickable pill with the crew's color dot
       * + the crew name. No crew: a muted "Not in a crew" pill.
       * Clicking the active chip navigates to the crew detail
       * popup at /app/team/crews?crew=:id. */
      .team-member-crew-chip {
        display: inline-flex; align-items: center; gap: 6px;
        margin-top: 6px;
        padding: 3px 10px 3px 8px;
        font-size: 12px; font-weight: 500;
        border-radius: 999px;
        background: rgba(102, 51, 153, 0.08);
        color: var(--primary, #663399);
        text-decoration: none;
        width: fit-content;
        transition: background 120ms ease;
      }
      .team-member-crew-chip:hover {
        background: rgba(102, 51, 153, 0.16);
      }
      .team-member-crew-chip-none {
        background: rgba(94, 84, 105, 0.10);
        color: var(--ink-soft, #5e5469);
        cursor: default;
      }
      .team-member-crew-color {
        width: 8px; height: 8px; border-radius: 50%;
        box-shadow: 0 0 0 1px rgba(0,0,0,0.1);
      }
      .team-role-pill {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 6px 14px;
        border-radius: 999px;
        font-size: 13px; font-weight: 500;
        width: fit-content;
        text-transform: capitalize;
      }
      .team-role-owner { background: rgba(199, 90, 60, 0.2); color: #8B0000; }
      .team-role-admin { background: rgba(167, 139, 250, 0.22); color: #5a2ca0; }
      .team-role-member { background: rgba(0, 0, 0, 0.08); color: rgba(0, 0, 0, 0.7); }
    </style>

    ${renderEntityPopup({
      entityName: 'member',
      queryParam: 'member',
      apiPrefix: '/api/orgs',
      supportsCreate: false, // members are invited, not created directly
      renderBody: () => `
        <div data-form-mode="view">
          <div class="form-name-static" data-popup="member-name" style="margin-bottom:12px;"></div>
        </div>
        <div class="form-grid">
          <div class="form-row" data-form-field="email">
            <span class="form-label">Email</span>
            <span data-form-mode="view"><span class="form-value mono" data-popup="member-email">—</span></span>
            <span data-form-mode="create" hidden></span>
          </div>
          <div class="form-row" data-form-field="role">
            <span class="form-label">Role</span>
            <span data-form-mode="view">
              <select class="form-input" id="member-role-select" data-popup="member-role-select" autocomplete="off" disabled style="width:auto;display:inline-block;padding:4px 10px;font-size:14px;font-weight:500;">
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="member">Member</option>
              </select>
            </span>
            <span data-form-mode="create" hidden></span>
          </div>
          <div class="form-row" data-form-field="acceptedAt">
            <span class="form-label">Joined</span>
            <span data-form-mode="view"><span class="form-value" data-popup="member-joined">—</span></span>
            <span data-form-mode="create" hidden></span>
          </div>
        </div>
      `,
      renderActions: () => `
        <div class="entity-popup-actions-row">
          <button type="button" class="btn btn-danger" data-action="popup-remove-member" hidden>Remove from team</button>
          <button type="button" class="btn btn-ghost" data-popup="member-self-note" hidden>You cannot remove yourself. Ask another owner.</button>
        </div>
      `,
    })}

    ${renderEntityPopup({
      entityName: 'invite',
      queryParam: 'invite',
      apiPrefix: '/api/orgs',
      supportsCreate: true, // "+ Invite teammate" creates a new invite
      renderBody: ({ mode }) => {
        if (mode === 'create') {
          return `
            <form class="entity-popup-create-form" id="invite-create-form" data-entity-popup-form>
              <h2 class="entity-popup-create-title">Invite a teammate</h2>
              <p class="muted" style="margin:0 0 16px;font-size:13px;">They'll get an email with a sign-up link valid for 7 days.</p>
              ${renderEntityFieldRow({ field: 'email', label: 'Email *', inputType: 'email', defaultValue: '', maxLength: 200, required: true, placeholder: 'teammate@company.com' })}
              ${renderEntitySelectRow({
                field: 'role',
                label: 'Role',
                defaultValue: 'member',
                required: true,
                options: [
                  { value: 'member', label: 'Member' },
                  { value: 'admin', label: 'Admin' },
                ],
              })}
              <div class="form-footer">
                <div class="form-footer-right">
                  <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                  <button type="submit" class="btn btn-cta">Send invite</button>
                </div>
              </div>
            </form>
          `;
        }
        return `
          <div data-form-mode="view">
            <div class="form-name-static" data-popup="invite-email" style="margin-bottom:12px;"></div>
          </div>
          <div class="form-grid">
            <div class="form-row" data-form-field="role">
              <span class="form-label">Role</span>
              <span data-form-mode="view"><span class="form-value" data-popup="invite-role">—</span></span>
              <span data-form-mode="create" hidden></span>
            </div>
            <div class="form-row" data-form-field="expiresAt">
              <span class="form-label">Expires</span>
              <span data-form-mode="view"><span class="form-value" data-popup="invite-expires">—</span></span>
              <span data-form-mode="create" hidden></span>
            </div>
          </div>
        `;
      },
      renderActions: () => `
        <div class="entity-popup-actions-row">
          <button type="button" class="btn btn-danger" data-action="popup-cancel-invite">Cancel invite</button>
        </div>
      `,
    })}

    ${entityPopupScript({ entityName: 'member', queryParam: 'member', apiPrefix: '/api/orgs', supportsCreate: false, renderBody: () => '', renderActions: () => '' })}
    ${entityPopupScript({ entityName: 'invite', queryParam: 'invite', apiPrefix: '/api/orgs', supportsCreate: true, renderBody: () => '', renderActions: () => '' })}

    <!-- v2 M2+ H0 (RBAC refactor, 2026-08-15) — role-change modal.
         Owner-only. The "Change role" button on each member row
         opens this modal. Confirm → POST /api/orgs/:id/members/:userId/role
         (gated by requireCapability('members.update_role')). -->
    <div class="role-change-modal-overlay" id="roleChangeModal" role="dialog" aria-modal="true" aria-labelledby="roleChangeModalTitle" hidden>
      <div class="role-change-modal">
        <h2 class="role-change-modal-title" id="roleChangeModalTitle">Change role for <span data-popup="role-change-user"></span></h2>
        <p class="role-change-modal-subtitle">Select a new role. The change is logged to the audit log.</p>
        <div data-popup="role-change-options"></div>
        <div class="role-change-modal-actions">
          <button type="button" class="btn btn-ghost" data-action="close-role-change">Cancel</button>
          <button type="button" class="btn btn-primary" data-action="confirm-role-change" disabled>Change role</button>
        </div>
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

        // ---- Member popup hydration (run on open) ----
        var memberPopup = document.getElementById('entityPopup_member');
        if (memberPopup) {
          memberPopup.addEventListener('entity-popup-opened', function (e) {
            var detail = e.detail || {};
            if (detail.mode === 'create') return;
            var card = detail.card;
            if (!card) return;
            var name = card.getAttribute('data-entity-name') || '—';
            var email = card.getAttribute('data-entity-email') || '—';
            var role = card.getAttribute('data-entity-role') || 'member';
            var acceptedAt = card.getAttribute('data-entity-acceptedAt') || '';
            var isSelf = card.getAttribute('data-entity-isSelf') === '1';
            var isLastOwner = card.getAttribute('data-entity-isLastOwner') === '1';
            var canRemove = card.getAttribute('data-entity-canRemove') === '1';
            // Name pill (read-only).
            var nameEl = memberPopup.querySelector('[data-popup="member-name"]');
            if (nameEl) nameEl.textContent = name;
            // Email.
            var emailEl = memberPopup.querySelector('[data-popup="member-email"]');
            if (emailEl) emailEl.textContent = email;
            // Role select (auto-save on change).
            var roleSel = memberPopup.querySelector('[data-popup="member-role-select"]');
            if (roleSel) {
              roleSel.value = role;
              // Only owners can change roles. Non-owners see a
              // disabled select. Self + last owner is also
              // disabled (server enforces, but client reflects).
              roleSel.disabled = !isOwner || isLastOwner;
              // Replace any previous change handler.
              roleSel.onchange = async function () {
                var newRole = roleSel.value;
                if (newRole === role) return;
                if (!confirm('Change ' + name + "'s role to " + newRole + '?')) {
                  roleSel.value = role;
                  return;
                }
                var userId = card.getAttribute('data-entity-id');
                roleSel.disabled = true;
                try {
                  var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/members/' + encodeURIComponent(userId) + '/role', {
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
                    roleSel.value = role;
                    roleSel.disabled = !isOwner || isLastOwner;
                  }
                } catch (err) {
                  toast('Network error', 'error');
                  roleSel.value = role;
                  roleSel.disabled = !isOwner || isLastOwner;
                }
              };
            }
            // Joined date.
            var joinedEl = memberPopup.querySelector('[data-popup="member-joined"]');
            if (joinedEl) {
              if (acceptedAt) {
                var d = new Date(parseInt(acceptedAt, 10) || 0);
                joinedEl.textContent = isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
              } else {
                joinedEl.textContent = '—';
              }
            }
            // Remove button visibility: owners can remove (except self
            // and last owner). Non-owners see a self-note if they're
            // looking at themselves; otherwise no actions.
            var removeBtn = memberPopup.querySelector('[data-action="popup-remove-member"]');
            var selfNote = memberPopup.querySelector('[data-popup="member-self-note"]');
            if (removeBtn) removeBtn.hidden = !canRemove;
            if (selfNote) selfNote.hidden = !(isSelf && !isOwner);
          });

          // Remove member handler.
          memberPopup.addEventListener('click', async function (e) {
            var btn = e.target.closest('[data-action="popup-remove-member"]');
            if (!btn) return;
            var userId = memberPopup.dataset.entityId;
            if (!userId) return;
            var nameEl = memberPopup.querySelector('[data-popup="member-name"]');
            var name = nameEl ? nameEl.textContent : 'this member';
            if (!confirm('Remove ' + name + ' from this org? They will lose access immediately.')) return;
            btn.disabled = true;
            try {
              var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/members/' + encodeURIComponent(userId), {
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
        }

        // ---- Invite popup hydration (run on open) ----
        var invitePopup = document.getElementById('entityPopup_invite');
        if (invitePopup) {
          invitePopup.addEventListener('entity-popup-opened', function (e) {
            var detail = e.detail || {};
            if (detail.mode === 'create') return;
            var card = detail.card;
            if (!card) return;
            var email = card.getAttribute('data-entity-email') || '—';
            var role = card.getAttribute('data-entity-role') || 'member';
            var expiresAt = parseInt(card.getAttribute('data-entity-expiresAt') || '0', 10) || 0;
            // Email pill.
            var emailEl = invitePopup.querySelector('[data-popup="invite-email"]');
            if (emailEl) emailEl.textContent = email;
            // Role.
            var roleEl = invitePopup.querySelector('[data-popup="invite-role"]');
            if (roleEl) roleEl.textContent = role.charAt(0).toUpperCase() + role.slice(1);
            // Expires.
            var expiresEl = invitePopup.querySelector('[data-popup="invite-expires"]');
            if (expiresEl) {
              if (expiresAt > 0) {
                var d = new Date(expiresAt);
                expiresEl.textContent = d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
              } else {
                expiresEl.textContent = '—';
              }
            }
          });

          // Cancel invite handler.
          invitePopup.addEventListener('click', async function (e) {
            var btn = e.target.closest('[data-action="popup-cancel-invite"]');
            if (!btn) return;
            var inviteId = invitePopup.dataset.entityId;
            if (!inviteId) return;
            if (!confirm('Cancel this invite?')) return;
            btn.disabled = true;
            try {
              var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/invites/' + encodeURIComponent(inviteId), {
                method: 'DELETE', credentials: 'include',
                headers: { 'content-type': 'application/json' }
              });
              var data = await res.json().catch(function () { return {}; });
              if (res.ok) {
                toast('Invite cancelled', 'success');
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
        }

        // ---- Create invite form submit ----
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#invite-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Sending…';
          }
          var body = {
            email: form.querySelector('[name="email"]').value.trim(),
            role: form.querySelector('[name="role"]').value,
          };
          try {
            var res = await fetch('/api/orgs/' + encodeURIComponent(orgId) + '/invites', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              toast('Invite sent to ' + body.email, 'success');
              setTimeout(function () { window.location.href = '/app/team?b=' + Date.now(); }, 400);
            } else {
              toast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Send invite';
              }
            }
          } catch (err) {
            toast('Network error', 'error');
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = 'Send invite';
            }
          }
        });
      })();

      // v2 M2+ H0 (RBAC refactor, 2026-08-15) — role-change modal.
      // Owner-only. The "Change role" button on each member row
      // opens this modal. The modal shows the 7 roles with
      // descriptions. Confirm → POST /api/orgs/:id/members/:userId/role
      // (gated by requireCapability('members.update_role')).
      // The change is logged to the audit log (per H3).
      (function () {
        var modal = document.getElementById('roleChangeModal');
        if (!modal) return;
        var selectedRole = null;
        var targetUserId = null;
        var targetUserName = null;
        var lastFocus = null;

        var ROLE_OPTIONS = [
          { role: 'owner',      label: 'Owner',      desc: 'The org belongs to them. Billing, member roles, org-delete.' },
          { role: 'admin',      label: 'Admin',      desc: 'All data + manage members + manage service providers.' },
          { role: 'manager',    label: 'Manager',    desc: 'Regional manager. All customer/bid/contract ops. Pro+ tier only.' },
          { role: 'accountant', label: 'Accountant', desc: 'Invoices + payments only. Never sees bid pricing. Pro+ tier only.' },
          { role: 'member',     label: 'Member',     desc: 'Day-to-day ops. Create customers, bids, contracts, schedule jobs.' },
          { role: 'crew',       label: 'Crew',       desc: 'Field worker. /app/crew surface only. Clock in/out.' },
          { role: 'viewer',     label: 'Viewer',     desc: 'Read-only on /app. For investors, board members, auditors. Pro+ tier only.' },
        ];

        function openModal(userId, userName, currentRole) {
          lastFocus = document.activeElement;
          targetUserId = userId;
          targetUserName = userName;
          selectedRole = null;
          modal.querySelector('[data-popup="role-change-user"]').textContent = userName;
          // Render the 7 role options.
          var optionsHtml = ROLE_OPTIONS.map(function (opt) {
            var selectedCls = opt.role === currentRole ? ' role-change-option-selected' : '';
            return '<div class="role-change-option' + selectedCls + '" data-role-option="' + opt.role + '">'
              + '<div class="role-change-option-name">' + opt.label + '</div>'
              + '<div class="role-change-option-description">' + opt.desc + '</div>'
              + '</div>';
          }).join('');
          modal.querySelector('[data-popup="role-change-options"]').innerHTML = optionsHtml;
          // Disable the confirm button until a role is selected.
          var confirmBtn = modal.querySelector('[data-action="confirm-role-change"]');
          if (confirmBtn) confirmBtn.disabled = true;
          modal.hidden = false;
          document.body.style.overflow = 'hidden';
        }
        function closeModal() {
          modal.hidden = true;
          document.body.style.overflow = '';
          if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
        }

        // Wire the "Change role" buttons.
        document.querySelectorAll('[data-action="change-role"]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            openModal(
              btn.getAttribute('data-user-id'),
              btn.getAttribute('data-user-name'),
              btn.getAttribute('data-current-role')
            );
          });
        });
        // Wire the role option clicks.
        modal.addEventListener('click', function (e) {
          var opt = e.target.closest('[data-role-option]');
          if (!opt) return;
          var role = opt.getAttribute('data-role-option');
          selectedRole = role;
          // Highlight the selected option.
          modal.querySelectorAll('[data-role-option]').forEach(function (el) {
            el.classList.toggle('role-change-option-selected', el.getAttribute('data-role-option') === role);
          });
          // Enable the confirm button.
          var confirmBtn = modal.querySelector('[data-action="confirm-role-change"]');
          if (confirmBtn) confirmBtn.disabled = false;
        });
        // Wire the close button + backdrop click + Escape.
        modal.querySelector('[data-action="close-role-change"]').addEventListener('click', closeModal);
        modal.addEventListener('click', function (e) {
          if (e.target === modal) closeModal();
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && !modal.hidden) closeModal();
        });
        // Wire the confirm button.
        modal.querySelector('[data-action="confirm-role-change"]').addEventListener('click', async function () {
          if (!selectedRole || !targetUserId) return;
          var confirmBtn = modal.querySelector('[data-action="confirm-role-change"]');
          if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Saving...'; }
          try {
            var orgId = window.location.pathname.split('/')[3] || ''; // /app/team/roster/:orgId
            // The route is PATCH /api/orgs/:id/members/:userId/role
            // (per the team.ts handler in app/src/routes/team.ts).
            var res = await fetch('/api/orgs/' + orgId + '/members/' + targetUserId + '/role', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: selectedRole })
            });
            if (!res.ok) {
              var err = await res.json().catch(function () { return {}; });
              toast(err.message || 'Failed to change role', 'error');
              if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Change role'; }
              return;
            }
            toast('Role updated to ' + selectedRole, 'success');
            // Reload the page to reflect the new state.
            // The bfcache-bust query param is the load-bearing
            // pattern for state-changing navigations (per
            // page.ts's bfcache handler).
            var bust = '?b=' + Date.now();
            window.location.href = window.location.pathname + bust;
          } catch (err) {
            toast('Network error', 'error');
            if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Change role'; }
          }
        });
      })();

      // Wire the new "Change role" button (replaces the old
      // inline <select> from the pre-H0 era).
      document.querySelectorAll('.btn-change-role').forEach(function (btn) {
        btn.setAttribute('data-action', 'change-role');
        btn.setAttribute('data-user-id', btn.getAttribute('data-user-id') || '');
        btn.setAttribute('data-user-name', btn.getAttribute('data-user-name') || '');
        btn.setAttribute('data-current-role', btn.getAttribute('data-current-role') || '');
      });
    </script>
  `;
  return renderShell({
    title: `Team · ${org.name}`,
    body,
    env: 'signed-in',
    user,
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

  // v2 M1 PR3 (2026-08-14) — per-member crew chip (Q4.5). For
  // each crew-type member, look up their current crew (if any)
  // so the roster shows "On: [Crew A]" / "Not in a crew" below
  // the email. The chip is clickable → opens the crew detail
  // popup at /app/team/crews?crew=:id. Only crew-type members
  // are candidates (office members don't go in crews).
  const crewRows = await db
    .select({
      userId: schema.crewMembers.userId,
      crewId: schema.crews.id,
      crewName: schema.crews.name,
      crewColor: schema.crews.color,
    })
    .from(schema.crewMembers)
    .innerJoin(schema.crews, eq(schema.crews.id, schema.crewMembers.crewId))
    .where(eq(schema.crewMembers.orgId, org.id));
  const crewByUserId: Record<string, { id: string; name: string; color: string | null }> = {};
  for (const r of crewRows) {
    crewByUserId[r.userId] = { id: r.crewId, name: r.crewName, color: r.crewColor };
  }

  let members = memberRows.map((r) => ({
    id: r.m.id,
    userId: r.m.userId,
    role: r.m.role,
    type: r.m.type,
    user: r.u ? { name: r.u.name, email: r.u.email } : null,
    acceptedAt: r.m.acceptedAt
      ? r.m.acceptedAt instanceof Date
        ? r.m.acceptedAt.toISOString()
        : String(r.m.acceptedAt)
      : null,
    crew: crewByUserId[r.m.userId] ?? null,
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
