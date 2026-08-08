/**
 * /app/prospects — Prospect list + create + convert.
 *
 * Server-rendered HTML. List of prospects (leads) with status filter
 * pills. The "+ New prospect" button shows an inline create form. Each
 * row has a "Convert to customer" button that posts to /api/prospects/:id/convert
 * and redirects to the new customer's row.
 *
 * v0.8 (week 8): first cut of the prospect pipeline. No kanban yet —
 * the dataset is small and a list with status filters is the right v1
 * shape. Kanban can land when we have 50+ prospects per org and the
 * filter-by-status approach stops being the fastest way to see "what's
 * stuck in 'contacted'".
 *
 * Per-row status transitions: click the status pill to open a small
 * dropdown with the allowedNext transitions. Picks POST to
 * /api/prospects/:id (PATCH status).
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';
import { PROSPECT_STATUS_TRANSITIONS, type ProspectStatus } from './prospects';

const appProspects = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appProspects.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const PROSPECT_STATUSES: ProspectStatus[] = ['new', 'contacted', 'quoted', 'won', 'lost'];

const SOURCE_LABELS: Record<string, string> = {
  web_form: 'Web form',
  referral: 'Referral',
  manual: 'Manual',
  import: 'Import',
};

function statusBadge(status: ProspectStatus): string {
  return `<span class="badge badge-${status}">${status}</span>`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

appProspects.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const status = qs.get('status');
  const validStatus = status && (PROSPECT_STATUSES as string[]).includes(status)
    ? (status as ProspectStatus)
    : null;
  const { q, sort, dir } = readListParams(qs, ['name', 'status', 'source', 'contact', 'updated'] as const, ['updated', 'desc'] as const);

  const filters = [eq(schema.prospects.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.prospects.status, validStatus));
  if (q) {
    // Search across every visible text column — name + the contact
    // fields + notes. The search input lives in the same card as the
    // table, and operators expect the box to match anything they can
    // see in the row.
    filters.push(
      or(
        like(schema.prospects.name, `%${q}%`),
        like(schema.prospects.contactName, `%${q}%`),
        like(schema.prospects.contactEmail, `%${q}%`),
        like(schema.prospects.contactPhone, `%${q}%`),
        like(schema.prospects.notes, `%${q}%`),
      )!
    );
  }

  const sortCol =
    sort === 'name' ? schema.prospects.name :
    sort === 'status' ? schema.prospects.status :
    sort === 'source' ? schema.prospects.source :
    sort === 'contact' ? schema.prospects.contactName :
    schema.prospects.updatedAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const prospectRows = await db
    .select()
    .from(schema.prospects)
    .where(and(...filters))
    .orderBy(order)
    .limit(200);

  const showCreate = c.req.query('new') === '1';

  const createForm = showCreate
    ? `<form class="card" id="prospect-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Company / prospect name *</label>
            <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower Office Group" autofocus />
          </div>
          <div class="field">
            <label>Source</label>
            <select name="source">
              <option value="manual" selected>Manual</option>
              <option value="web_form">Web form</option>
              <option value="referral">Referral</option>
              <option value="import">Import</option>
            </select>
          </div>
          <div class="field">
            <label>Contact name</label>
            <input type="text" name="contactName" maxlength="200" />
          </div>
          <div class="field">
            <label>Contact email</label>
            <input type="email" name="contactEmail" maxlength="200" />
          </div>
          <div class="field">
            <label>Contact phone</label>
            <input type="text" name="contactPhone" maxlength="50" />
          </div>
        </div>
        <div class="field">
          <label>Notes</label>
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes (e.g. source, follow-up dates)"></textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Add prospect</button>
          <a class="btn btn-ghost" href="/app/prospects">Cancel</a>
        </div>
      </form>`
    : '';

  const filterLinks = [
    `<a href="${buildHref('/app/prospects', qs, { status: null })}"${validStatus === null ? ' class="active"' : ''}>All</a>`,
    ...PROSPECT_STATUSES.map(
      (s) => `<a href="${buildHref('/app/prospects', qs, { status: s })}"${validStatus === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  // The list lives in a card with status filter + search at the top
  // so the filters feel like properties of the table, not separate
  // sections. Same pattern as /app/team.
  const tableBody = prospectRows.length === 0
    ? `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All prospects <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, '/app/prospects', { placeholder: 'Search name, contact, notes…' })}
        </div>
        <div class="table-empty">
          <h2 style="margin:0 0 8px;font-size:20px;">${validStatus ? `No ${validStatus} prospects.` : 'No prospects yet'}</h2>
          <p style="margin:0 0 20px;">${validStatus ? 'Try a different status or add a new prospect.' : 'Add your first lead to start the pipeline.'}</p>
        </div>
      </div>`
    : `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All prospects <span class="muted">(${prospectRows.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, '/app/prospects', { placeholder: 'Search name, contact, notes…' })}
        </div>
        <table class="table">
        <thead>
          <tr>
            ${sortTh('name', 'Name', sort, dir, qs, ['updated'] as const, 'left', '/app/prospects')}
            ${sortTh('status', 'Status', sort, dir, qs, ['updated'] as const, 'left', '/app/prospects')}
            ${sortTh('source', 'Source', sort, dir, qs, ['updated'] as const, 'left', '/app/prospects')}
            ${sortTh('contact', 'Contact', sort, dir, qs, ['updated'] as const, 'left', '/app/prospects')}
            ${sortTh('updated', 'Updated', sort, dir, qs, ['updated'] as const, 'left', '/app/prospects')}
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${prospectRows.map((p) => {
            const allowedNext = PROSPECT_STATUS_TRANSITIONS[p.status as ProspectStatus] ?? [];
            const dropdownId = `pdrop-${escape(p.id)}`;
            return `
            <tr data-prospect-id="${escape(p.id)}">
              <td>
                <div style="font-weight:500;">${escape(p.name)}</div>
                ${p.contactEmail ? `<div class="field-hint"><a href="mailto:${escape(p.contactEmail)}">${escape(p.contactEmail)}</a></div>` : ''}
              </td>
              <td>
                <div style="position:relative;display:inline-block;" data-status-wrap>
                  <button class="badge badge-${escape(p.status)}" data-action="open-status-menu" aria-haspopup="menu" aria-expanded="false" style="border:0;cursor:${allowedNext.length > 0 ? 'pointer' : 'default'};font-family:inherit;font-size:inherit;letter-spacing:inherit;text-transform:inherit;color:inherit;background:inherit;padding:inherit;">${escape(p.status)}</button>
                  ${allowedNext.length > 0 ? `
                    <div class="status-menu" data-status-menu id="${dropdownId}" hidden role="menu">
                      ${allowedNext.map((next) => `<button type="button" class="status-menu-item" data-action="transition-status" data-next="${next}">${SOURCE_LABELS[next] ?? next}</button>`).join('')}
                    </div>
                  ` : ''}
                </div>
              </td>
              <td><span class="field-hint">${escape(SOURCE_LABELS[p.source] ?? p.source)}</span></td>
              <td>
                ${p.contactName ? escape(p.contactName) : '<span style="color:var(--paper-3)">—</span>'}
                ${p.contactPhone ? `<div class="field-hint">${escape(p.contactPhone)}</div>` : ''}
              </td>
              <td>${formatDate(p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt)}</td>
              <td style="text-align:right;">
                <button class="btn btn-sm btn-primary" data-action="convert"${p.status === 'won' || p.status === 'lost' ? ' disabled title="Re-engage or move to new first"' : ''}>Convert</button>
                <button class="btn btn-sm btn-danger" data-action="delete">×</button>
              </td>
            </tr>
          `;
          }).join('')}
        </tbody>
      </table>
      </div>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${prospectRows.length} ${prospectRows.length === 1 ? 'prospect' : 'prospects'}</span>
          <h1>Prospects</h1>
          <p class="page-sub">Leads in the pipeline. Convert to a customer when you close the deal.</p>
        </div>
        <a class="btn btn-primary" href="/app/prospects?new=1">+ New prospect</a>
      </div>

      ${createForm}
      ${tableBody}
    </div>

    <style>
      .status-menu {
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        min-width: 140px;
        background: var(--ink-2);
        border: 1px solid var(--rule-strong);
        border-radius: 8px;
        padding: 4px;
        z-index: 50;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
      }
      .status-menu-item {
        display: block; width: 100%;
        padding: 7px 10px;
        background: transparent;
        border: 0;
        text-align: left;
        color: var(--paper-2);
        font-size: 13px;
        border-radius: 4px;
        cursor: pointer;
        font-family: inherit;
      }
      .status-menu-item:hover { background: var(--rule); color: var(--paper); }
    </style>

    <script>
      (function () {
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        var form = document.getElementById('prospect-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Adding…';
            var body = {};
            form.querySelectorAll('input, textarea, select').forEach(function (i) {
              if (i.name && i.value) body[i.name] = i.value;
            });
            try {
              var res = await fetch('/api/prospects', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Prospect added', 'success');
                setTimeout(function () { window.location.href = '/app/prospects'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Add prospect';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Add prospect';
            }
          });
        }

        // Status dropdown open/close.
        document.addEventListener('click', function (ev) {
          var openBtn = ev.target.closest('[data-action="open-status-menu"]');
          if (openBtn) {
            ev.stopPropagation();
            var wrap = openBtn.closest('[data-status-wrap]');
            var menu = wrap && wrap.querySelector('[data-status-menu]');
            if (!menu) return;
            // Close all other menus first.
            document.querySelectorAll('[data-status-menu]').forEach(function (m) { if (m !== menu) m.hidden = true; });
            menu.hidden = !menu.hidden;
            return;
          }
          // Click outside closes all.
          document.querySelectorAll('[data-status-menu]').forEach(function (m) { m.hidden = true; });
        });

        // Status transition pick.
        document.addEventListener('click', async function (ev) {
          var item = ev.target.closest('[data-action="transition-status"]');
          if (!item) return;
          var row = item.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          var next = item.getAttribute('data-next');
          if (!id || !next) return;
          item.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ status: next })
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Status updated to ' + next, 'success');
              setTimeout(function () { window.location.reload(); }, 300);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              item.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            item.disabled = false;
          }
        });

        // Convert to customer.
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="convert"]');
          if (!btn) return;
          var row = btn.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Convert this prospect to a customer? This will mark the prospect as Won and create a customer record.')) return;
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Converting…';
          try {
            var res = await fetch('/api/prospects/' + id + '/convert', {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({})
            });
            var data = await res.json();
            if (res.ok) {
              tidyToast('Converted to customer', 'success');
              setTimeout(function () { window.location.href = '/app/customers'; }, 500);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
            btn.textContent = oldText;
          }
        });

        // Delete.
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('tr[data-prospect-id]');
          if (!row) return;
          var id = row.getAttribute('data-prospect-id');
          if (!id) return;
          if (!confirm('Delete this prospect?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/prospects/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
            if (res.ok) {
              tidyToast('Deleted', 'success');
              setTimeout(function () { window.location.reload(); }, 400);
            } else {
              var data = await res.json().catch(function () { return {}; });
              tidyToast(data.message || 'Failed', 'error');
              btn.disabled = false;
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            btn.disabled = false;
          }
        });
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Prospects · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Prospects' })),
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appProspects;
