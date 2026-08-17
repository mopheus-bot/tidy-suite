/**
 * /app/team/service-providers — org-admin SP management UI.
 *
 * v2 M2+ H2d (2026-08-16) — Org admin UI for Service Providers.
 * The H2a-c stream shipped the data model + the SP auth context +
 * the org admin API (9 endpoints under /api/service-providers/*).
 * H2d is the OPERATOR-FACING surface that calls those APIs.
 *
 * The page tree:
 *   GET  /app/team/service-providers                  — list (filters by status + role)
 *   GET  /app/team/service-providers/invite          — invite form (org-admin-only)
 *   GET  /app/team/service-providers/:id              — detail page (profile + assignments + audit log + deactivate)
 *   POST /app/team/service-providers/:id/deactivate  — deactivate action (form submit)
 *
 * Role gates (inline, matching the roster pattern):
 *   - list + detail: any of owner/admin/manager/member/viewer (read)
 *   - invite + deactivate: owner/admin only (manage)
 *
 * The page is the operator-facing complement to the H7 customer portal:
 * the customer logs in to /portal to see their bids + invoices + messages;
 * the operator logs in to /app/team/service-providers to manage the SPs
 * who actually do the work.
 *
 * The "scope badge" (read-only / scheduling / full) on each row + the
 * assignment table is the operator's at-a-glance indicator of what each
 * SP can do. New in H2d per DB-HARDEN.md §2.7.
 *
 * The SP detail page is a dedicated URL (not a popup-on-list) because the
 * detail surface is wider than the entity-popup generic (assignments +
 * audit log + deactivate button) — the dedicated page is simpler than
 * a custom popup config. The customer popup pattern (V3 entity-popup)
 * is for simpler CRUD; SP detail is a focused detail view.
 *
 * New brand CSS classes (added in H2d, see page.ts):
 *   .sp-list-page      — the list page wrapper
 *   .invite-form       — the invite form layout
 *   .sp-detail-popup   — the detail page wrapper (despite the name, it's a page; the class name mirrors the §2.7 spec)
 *   .scope-badge       — the per-SP scope pill
 *   .team-subnav       — the Members / Crews / Service providers sub-nav at the top of every /app/team/* sub-page
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { loadUserOrgs, getTrialState, type AppContext, type Role } from '../lib/auth-middleware';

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

/** The 3 sub-nav items, in the order they appear on the team sub-pages. */
const TEAM_SUBNAV_ITEMS: Array<{ label: string; href: string }> = [
  { label: 'Members', href: '/app/team/roster' },
  { label: 'Activity', href: '/app/team/activity' },
  { label: 'Crews', href: '/app/team/crews' },
  { label: 'Service providers', href: '/app/team/service-providers' },
];

/** Render the team sub-nav. The `active` slug gets the .active class. */
function renderTeamSubnav(activeHref: string): string {
  const items = TEAM_SUBNAV_ITEMS.map((it) => {
    const cls = it.href === activeHref ? 'team-subnav-item active' : 'team-subnav-item';
    return `<a class="${cls}" href="${escape(it.href)}">${escape(it.label)}</a>`;
  }).join('');
  return `<nav class="team-subnav" aria-label="Team sections">${items}</nav>`;
}

/** Scope → label map. Per the H2a spec the scope enum is
 *  'read_only' | 'scheduling_only' | 'full'. The badge label
 *  is what the operator sees in the UI. */
const SCOPE_LABEL: Record<string, string> = {
  read_only: 'Read-only',
  scheduling_only: 'Scheduling',
  full: 'Full',
};

/** Status → human label. */
const STATUS_LABEL: Record<string, string> = {
  invited: 'Invited',
  active: 'Active',
  deactivated: 'Deactivated',
};

/** Role → human label. */
const ROLE_LABEL: Record<string, string> = {
  cleaner: 'Cleaner',
  plumber: 'Plumber',
  electrician: 'Electrician',
  other: 'Other',
};

function formatDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatRelativeTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  const diffMs = Date.now() - d.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  const week = Math.floor(day / 7);
  if (week < 4) return `${week}w ago`;
  const month = Math.floor(day / 30);
  if (month < 12) return `${month}mo ago`;
  const year = Math.floor(day / 365);
  return `${year}y ago`;
}

// ============================================================================
// §1. GET /app/team/service-providers — list page
// ============================================================================

/**
 * v2 M2+ H2d (2026-08-16) — SP list page. Shows every SP in
 * the org (active, invited, deactivated) with a status pill +
 * the job-assignment count per row. The list supports 2
 * independent filter params:
 *   - ?status=invited|active|deactivated
 *   - ?role=cleaner|plumber|electrician|other
 *
 * The invite button is gated by the org's role
 * (owner/admin only — the inline role check is the
 * service_providers.manage gate). The list is gated by
 * service_providers.read (any of owner/admin/manager/member/viewer).
 */
app.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  // service_providers.read gate — any member.
  const ALLOWED: Role[] = ['owner', 'admin', 'manager', 'member', 'viewer'];
  if (!ALLOWED.includes(org.role)) {
    return c.html(
      renderShell({
        title: 'Service providers — access denied',
        env: 'signed-in',
        user,
        orgs,
        currentPath: c.req.path,
        body: `<div class="cream-card"><h1>Access denied</h1><p>You don't have permission to view service providers in this org.</p></div>`,
      }),
      403
    );
  }
  const trial = await getTrialState(c, org.id);
  const db = getDb(c.env.DB);

  // Parse filters.
  const statusFilter = c.req.query('status');
  const roleFilter = c.req.query('role');
  const VALID_STATUS = ['invited', 'active', 'deactivated'];
  const VALID_ROLE = ['cleaner', 'plumber', 'electrician', 'other'];
  const where = and(
    eq(schema.serviceProviders.orgId, org.id),
    statusFilter && VALID_STATUS.includes(statusFilter)
      ? eq(schema.serviceProviders.status, statusFilter as 'invited' | 'active' | 'deactivated')
      : sql`1=1`,
    roleFilter && VALID_ROLE.includes(roleFilter)
      ? eq(schema.serviceProviders.role, roleFilter as 'cleaner' | 'plumber' | 'electrician' | 'other')
      : sql`1=1`
  );
  const spRows = await db
    .select()
    .from(schema.serviceProviders)
    .where(where)
    .orderBy(desc(schema.serviceProviders.createdAt))
    .limit(500);

  // For each SP, count assignments so the list shows "X jobs".
  // One query per SP is N+1 but the typical org has <50 SPs;
  // the count is a simple indexed lookup, so it's fast enough.
  // The H2e dashboard will batch this if it becomes a hot path.
  const assignmentCounts = new Map<string, number>();
  for (const sp of spRows) {
    const countRow = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.serviceProviderAssignments)
      .where(eq(schema.serviceProviderAssignments.serviceProviderId, sp.id));
    assignmentCounts.set(sp.id, Number(countRow[0]?.n ?? 0));
  }

  const isOwnerOrAdmin = org.role === 'owner' || org.role === 'admin';

  const rows = spRows.map((sp) => {
    const spIdEsc = escape(sp.id);
    const nameEsc = escape(sp.name);
    const emailEsc = escape(sp.email);
    const roleEsc = escape(ROLE_LABEL[sp.role] ?? sp.role);
    const statusEsc = escape(STATUS_LABEL[sp.status] ?? sp.status);
    const jobCount = assignmentCounts.get(sp.id) ?? 0;
    return `
      <li class="sp-list-row">
        <a class="sp-list-name" href="/app/team/service-providers/${spIdEsc}">${nameEsc}</a>
        <div class="sp-list-meta">
          <span class="status-pill status-${escape(sp.status)}">${statusEsc}</span>
          <span>${roleEsc}</span>
          <span>${jobCount} ${jobCount === 1 ? 'job' : 'jobs'}</span>
          <span class="sp-list-email">${emailEsc}</span>
        </div>
        <div class="sp-list-action">
          <a class="secondary" href="/app/team/service-providers/${spIdEsc}">View →</a>
        </div>
      </li>
    `;
  }).join('');

  // Filter pills. Each pill is a link that toggles the filter;
  // the "All" link clears all filters.
  const statusPills = VALID_STATUS.map((s) => {
    const params = new URLSearchParams();
    if (s) params.set('status', s);
    if (roleFilter) params.set('role', roleFilter);
    const qs = params.toString();
    return `<a class="sp-filter-pill ${statusFilter === s ? 'sp-filter-pill-active' : ''}" href="/app/team/service-providers${qs ? '?' + qs : ''}">${escape(STATUS_LABEL[s]!)}</a>`;
  }).join('');
  const rolePills = VALID_ROLE.map((r) => {
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    if (r) params.set('role', r);
    const qs = params.toString();
    return `<a class="sp-filter-pill ${roleFilter === r ? 'sp-filter-pill-active' : ''}" href="/app/team/service-providers${qs ? '?' + qs : ''}">${escape(ROLE_LABEL[r]!)}</a>`;
  }).join('');
  const allPillParams = new URLSearchParams();
  const allPillHref = `/app/team/service-providers${allPillParams.toString() ? '?' + allPillParams.toString() : ''}`;
  const filterPills = `
    <div class="sp-list-filters">
      <span class="sp-list-filters-label">Status:</span>
      <a class="sp-filter-pill ${!statusFilter ? 'sp-filter-pill-active' : ''}" href="${allPillHref}">All</a>
      ${statusPills}
      <span class="sp-list-filters-label" style="margin-left:16px;">Role:</span>
      ${rolePills}
    </div>
  `;

  const body = `
    <div class="cream-card sp-list-page">
      ${renderTeamSubnav('/app/team/service-providers')}
      <div class="sp-list-header">
        <h1>Service providers</h1>
        ${isOwnerOrAdmin ? `<a class="cta" href="/app/team/service-providers/invite">+ Invite service provider</a>` : ''}
      </div>
      <p class="lede">People who can sign in to do work on behalf of ${escape(org.name)}. Each provider has a scope (read-only / scheduling / full) that controls what they can do on their assigned jobs.</p>
      ${spRows.length === 0 ? `
        <div class="cream-card-sm" style="text-align:center;padding:48px 24px;">
          <p class="lede">No service providers yet. ${isOwnerOrAdmin ? 'Invite your first one to get started.' : 'Ask an org admin to invite one.'}</p>
        </div>
      ` : `
        ${filterPills}
        <ul class="sp-list">${rows}</ul>
      `}
    </div>
  `;

  return c.html(
    renderShell({
      title: 'Service providers',
      env: 'signed-in',
      user,
      orgs,
      trial,
      currentPath: c.req.path,
      body,
    })
  );
});

// ============================================================================
// §2. GET /app/team/service-providers/invite — invite form
// ============================================================================

/**
 * v2 M2+ H2d (2026-08-16) — SP invite form. The form posts
 * to the H2c POST /api/service-providers/invite endpoint.
 * On success, the API returns the onboardUrl — the form's
 * inline script shows a success panel with a copy-link
 * input (in case the email failed to send — the API
 * contract returns onboardUrl regardless per the
 * SEND-THE-EMAIL hard rule).
 *
 * Gated by service_providers.manage (owner/admin only).
 */
app.get('/invite', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.html(
      renderShell({
        title: 'Service providers — access denied',
        env: 'signed-in',
        user,
        orgs,
        currentPath: c.req.path,
        body: `<div class="cream-card"><h1>Access denied</h1><p>Only org owners and admins can invite service providers.</p></div>`,
      }),
      403
    );
  }
  const trial = await getTrialState(c, org.id);

  const errorParam = c.req.query('error');
  const errorMessage = errorParam
    ? `<div class="status status-error" style="margin:16px 0;">${escape(errorParam)}</div>`
    : '';

  const body = `
    <div class="cream-card invite-form">
      ${renderTeamSubnav('/app/team/service-providers')}
      <a class="sp-detail-back" href="/app/team/service-providers">← All service providers</a>
      <h1>Invite a service provider</h1>
      <p class="lede">Send an invite to a cleaner, plumber, electrician, or other service provider. They'll get a link to set their password and start receiving job assignments.</p>
      ${errorMessage}
      <form id="invite-form" class="invite-form-body" novalidate>
        <div class="form-grid">
          <label class="form-row">
            <span class="form-label">Name <span class="form-required">*</span></span>
            <input class="form-input" type="text" name="name" required maxlength="200" placeholder="e.g. Maria Rodriguez" />
          </label>
          <label class="form-row">
            <span class="form-label">Email <span class="form-required">*</span></span>
            <input class="form-input" type="email" name="email" required maxlength="200" placeholder="maria@example.com" />
          </label>
          <label class="form-row">
            <span class="form-label">Phone</span>
            <input class="form-input" type="tel" name="phone" maxlength="50" placeholder="(optional)" />
          </label>
          <label class="form-row">
            <span class="form-label">Role <span class="form-required">*</span></span>
            <select class="form-input" name="role" required>
              <option value="">— select —</option>
              <option value="cleaner">Cleaner</option>
              <option value="plumber">Plumber</option>
              <option value="electrician">Electrician</option>
              <option value="other">Other</option>
            </select>
          </label>
        </div>
        <div class="invite-form-actions">
          <button type="submit" class="cta" id="invite-submit">Send invite</button>
          <a class="secondary" href="/app/team/service-providers">Cancel</a>
        </div>
        <div id="invite-status" class="invite-form-status"></div>
      </form>
    </div>
    <script>
      (function () {
        var form = document.getElementById('invite-form');
        var status = document.getElementById('invite-status');
        var submit = document.getElementById('invite-submit');
        if (!form || !status || !submit) return;
        form.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var name = (form.querySelector('input[name="name"]') || {}).value || '';
          var email = (form.querySelector('input[name="email"]') || {}).value || '';
          var phone = (form.querySelector('input[name="phone"]') || {}).value || '';
          var role = (form.querySelector('select[name="role"]') || {}).value || '';
          if (!name.trim() || !email.trim() || !role) {
            status.innerHTML = '<div class="status status-error">Name, email, and role are required.</div>';
            return;
          }
          submit.disabled = true;
          submit.textContent = 'Sending…';
          status.innerHTML = '';
          fetch('/api/service-providers/invite', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name.trim(), email: email.trim().toLowerCase(), phone: phone.trim(), role: role })
          }).then(function (r) {
            return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; });
          }).then(function (res) {
            if (res.ok) {
              var url = (res.body && res.body.onboardUrl) || '';
              status.innerHTML = '<div class="status status-success"><strong>Invite sent.</strong> ' + (url ? 'Onboard link (copy if the email fails): <input class="form-input" type="text" readonly value="' + url + '" style="margin-top:8px;font-family:monospace;font-size:12px;" /></div>' : '') + '<p style="margin-top:12px;"><a class="cta" href="/app/team/service-providers">View all service providers →</a></p>';
              // bfcache-bust on the back link (per cross-project memory 2026-08-11).
              var backLink = document.querySelector('.sp-detail-back');
              if (backLink) backLink.href = backLink.href + '?b=' + Date.now();
            } else {
              submit.disabled = false;
              submit.textContent = 'Send invite';
              var msg = (res.body && (res.body.message || res.body.error)) || 'Could not send invite.';
              status.innerHTML = '<div class="status status-error">' + msg + '</div>';
            }
          }).catch(function () {
            submit.disabled = false;
            submit.textContent = 'Send invite';
            status.innerHTML = '<div class="status status-error">Network error. Please try again.</div>';
          });
        });
      })();
    </script>
  `;

  return c.html(
    renderShell({
      title: 'Invite service provider',
      env: 'signed-in',
      user,
      orgs,
      trial,
      currentPath: c.req.path,
      body,
    })
  );
});

// ============================================================================
// §3. GET /app/team/service-providers/:id — detail page
// ============================================================================

/**
 * v2 M2+ H2d (2026-08-16) — SP detail page. Shows the SP's
 * profile + their assignments + their audit log + the
 * deactivate button. The page is dedicated (not a popup)
 * because the surface is wider than the V3 entity-popup
 * generic.
 *
 * The assignments table shows the SP's job assignments
 * (cleaning / maintenance / inspection / other + scope).
 * The audit log table shows the SP's recent actions
 * (login, password_set, deactivated, etc.) — capped at
 * 200 entries per the H2c API contract.
 *
 * The deactivate button is gated by service_providers.manage
 * (owner/admin only). The deactivate action is a form
 * submit (not a fetch) — same pattern as the customer
 * portal's logout, to avoid the bfcache stale-state bug.
 */
app.get('/:id', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  const spId = c.req.param('id');
  if (!spId) return c.redirect('/app/team/service-providers');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const ALLOWED: Role[] = ['owner', 'admin', 'manager', 'member', 'viewer'];
  if (!ALLOWED.includes(org.role)) {
    return c.html(
      renderShell({
        title: 'Service provider — access denied',
        env: 'signed-in',
        user,
        orgs,
        currentPath: c.req.path,
        body: `<div class="cream-card"><h1>Access denied</h1><p>You don't have permission to view this service provider.</p></div>`,
      }),
      403
    );
  }
  const trial = await getTrialState(c, org.id);
  const db = getDb(c.env.DB);

  // Fetch the SP, scoped to the org.
  const spRows = await db
    .select()
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (spRows.length === 0) {
    return c.html(
      renderShell({
        title: 'Service provider not found',
        env: 'signed-in',
        user,
        orgs,
        currentPath: c.req.path,
        body: `<div class="cream-card sp-detail-popup"><a class="sp-detail-back" href="/app/team/service-providers">← All service providers</a><h1>Not found</h1><p class="lede">No service provider with that id in this org.</p></div>`,
      }),
      404
    );
  }
  const sp = spRows[0]!;

  // Fetch assignments + audit log in parallel.
  const [assignmentRows, auditRows] = await Promise.all([
    db
      .select()
      .from(schema.serviceProviderAssignments)
      .where(eq(schema.serviceProviderAssignments.serviceProviderId, sp.id))
      .orderBy(asc(schema.serviceProviderAssignments.createdAt)),
    /* @allow-raw — scoped by serviceProviderId (SP is the org-scope, not the org) */
    db
      .select()
      .from(schema.serviceProviderAuditLog)
      .where(eq(schema.serviceProviderAuditLog.serviceProviderId, sp.id))
      .orderBy(desc(schema.serviceProviderAuditLog.createdAt))
      .limit(200),
  ]);

  // Render assignments.
  const assignmentsHtml = assignmentRows.length === 0
    ? '<p class="lede">No job assignments yet. Add jobs in the operator app to give this provider work.</p>'
    : `<ul class="sp-assignments">
        ${assignmentRows.map((a) => `
          <li class="sp-assignment-row">
            <span class="sp-assignment-job">${escape(a.jobType)} #${escape(a.jobId.slice(0, 8))}</span>
            <span class="scope-badge scope-${escape(a.scope)}">${escape(SCOPE_LABEL[a.scope] ?? a.scope)}</span>
            <span class="sp-assignment-date">${formatDate(a.createdAt.getTime())}</span>
          </li>
        `).join('')}
      </ul>`;

  // Render audit log.
  const auditHtml = auditRows.length === 0
    ? '<p class="lede">No activity yet. Actions will appear here as the provider signs in + uses the portal.</p>'
    : `<ul class="sp-audit">
        ${auditRows.slice(0, 50).map((r) => {
          const metaStr = r.metadata ? String(r.metadata) : '';
          const meta = metaStr.length > 0 ? metaStr.slice(0, 120) : '';
          return `
            <li class="sp-audit-row">
              <span class="sp-audit-action">${escape(r.action)}</span>
              <span class="sp-audit-when">${formatRelativeTime(r.createdAt.getTime())}</span>
              ${meta ? `<span class="sp-audit-meta">${escape(meta)}</span>` : ''}
            </li>
          `;
        }).join('')}
      </ul>`;

  const isOwnerOrAdmin = org.role === 'owner' || org.role === 'admin';
  const canDeactivate = isOwnerOrAdmin && sp.status !== 'deactivated';
  const deactivateButton = canDeactivate
    ? `<form class="sp-deactivate-form" method="post" action="/app/team/service-providers/${escape(sp.id)}/deactivate" onsubmit="return confirm('Deactivate ${escape(sp.name)}? They will lose access to all jobs immediately.');">
         <button type="submit" class="sp-deactivate-btn">Deactivate</button>
       </form>`
    : '';

  const body = `
    <div class="cream-card sp-detail-popup">
      ${renderTeamSubnav('/app/team/service-providers')}
      <a class="sp-detail-back" href="/app/team/service-providers">← All service providers</a>
      <h1>${escape(sp.name)}</h1>
      <div class="sp-detail-meta">
        <span class="status-pill status-${escape(sp.status)}">${escape(STATUS_LABEL[sp.status] ?? sp.status)}</span>
        <span>${escape(ROLE_LABEL[sp.role] ?? sp.role)}</span>
        <span>${escape(sp.email)}</span>
        ${sp.phone ? `<span>${escape(sp.phone)}</span>` : ''}
      </div>
      <div class="sp-detail-grid">
        <div class="sp-detail-section">
          <h2>Profile</h2>
          <dl class="sp-detail-dl">
            <dt>Invited</dt><dd>${formatDate(sp.invitedAt.getTime())} <span class="sp-detail-faint">(${formatRelativeTime(sp.invitedAt.getTime())})</span></dd>
            ${sp.activatedAt ? `<dt>Activated</dt><dd>${formatDate(sp.activatedAt.getTime())} <span class="sp-detail-faint">(${formatRelativeTime(sp.activatedAt.getTime())})</span></dd>` : ''}
            ${sp.deactivatedAt ? `<dt>Deactivated</dt><dd>${formatDate(sp.deactivatedAt.getTime())} <span class="sp-detail-faint">(${formatRelativeTime(sp.deactivatedAt.getTime())})</span></dd>` : ''}
          </dl>
        </div>
        <div class="sp-detail-section">
          <h2>Job assignments <span class="sp-detail-count">(${assignmentRows.length})</span></h2>
          ${assignmentsHtml}
        </div>
        <div class="sp-detail-section">
          <h2>Recent activity <span class="sp-detail-count">(${auditRows.length})</span></h2>
          ${auditHtml}
        </div>
      </div>
      ${deactivateButton}
    </div>
  `;

  return c.html(
    renderShell({
      title: sp.name,
      env: 'signed-in',
      user,
      orgs,
      trial,
      currentPath: c.req.path,
      body,
    })
  );
});

// ============================================================================
// §4. POST /app/team/service-providers/:id/deactivate — deactivate action
// ============================================================================

/**
 * v2 M2+ H2d (2026-08-16) — Deactivate form submit. Flips
 * the SP's status to 'deactivated' + revokes all SP
 * sessions + deletes pending invites + writes an audit
 * log row. On success, redirects back to the SP detail
 * page (with a bfcache-bust query param per the
 * cross-project memory 2026-08-11).
 *
 * The form is a real submit (not a fetch) — same pattern
 * as the customer portal's logout, to avoid the bfcache
 * stale-state bug.
 *
 * Gated by service_providers.manage (owner/admin only).
 */
app.post('/:id/deactivate', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');
  const spId = c.req.param('id');
  if (!spId) return c.redirect('/app/team/service-providers');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.text('Forbidden', 403);
  }
  const db = getDb(c.env.DB);
  // The org + status checks are inline (matches the H2c API).
  const existing = await db
    .select({ id: schema.serviceProviders.id, status: schema.serviceProviders.status })
    .from(schema.serviceProviders)
    .where(
      and(
        eq(schema.serviceProviders.id, spId),
        eq(schema.serviceProviders.orgId, org.id)
      )
    )
    .limit(1);
  if (existing.length === 0) {
    return c.text('Not found', 404);
  }
  if (existing[0]!.status === 'deactivated') {
    // Idempotent: already deactivated, just redirect.
    return c.redirect(`/app/team/service-providers/${spId}?b=${Date.now()}`);
  }
  const now = new Date();
  await db
    .update(schema.serviceProviders)
    .set({ status: 'deactivated', deactivatedAt: now, updatedAt: now })
    .where(eq(schema.serviceProviders.id, spId));
  // Revoke all active sessions (matches the H2c DELETE endpoint).
  await db
    .delete(schema.serviceProviderSessions)
    .where(eq(schema.serviceProviderSessions.serviceProviderId, spId));
  // Delete pending invites (matches the H2c DELETE endpoint).
  await db
    .delete(schema.serviceProviderInvites)
    .where(eq(schema.serviceProviderInvites.serviceProviderId, spId));
  // Write the audit log row.
  const auditId = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.serviceProviderAuditLog).values({
    id: auditId,
    serviceProviderId: spId,
    orgId: org.id,
    action: 'deactivated',
    targetType: 'service_provider',
    targetId: spId,
    metadata: JSON.stringify({
      ip: c.req.header('cf-connecting-ip') ?? null,
      userAgent: c.req.header('user-agent') ?? null,
      method: 'org_admin_form',
    }),
    createdAt: now,
  });
  return c.redirect(`/app/team/service-providers/${spId}?b=${Date.now()}`);
});

export default app;
