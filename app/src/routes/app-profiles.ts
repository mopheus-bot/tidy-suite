/**
 * /app/pipeline/profiles — Price profile list + popup (PR 3.2).
 *
 * NAV-RESTRUCTURE PR 3.2 (2026-08-12) — refactored to the popup
 * pattern. The list is the only URL; the detail view AND the
 * new-profile form are popups on that URL, activated by query
 * param:
 *
 *   /app/pipeline/profiles                          — the list
 *   /app/pipeline/profiles?profile=prf_123         — detail popup
 *   /app/pipeline/profiles?new=1                   — create popup
 *
 * The popup uses the form-parity style (the same structure as
 * the previous /app/profiles?new=1 form — purple-pill name at
 * the top, label + value + suffix rows, productivity sub-section
 * with its own border-top, footer with action buttons). The
 * productivity sub-section is bespoke (the per-task list of
 * {task, rate} pairs) — the rest of the form is the shared
 * form-row helper.
 *
 * Old /app/profiles?new=1 URL still works (301-redirected to
 * /app/pipeline/profiles?new=1) — see src/index.ts.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, renderTabSubnav, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, sortDropdown as sharedSortDropdown, type SortDir } from '../lib/list';
import { renderEntityPopup, entityPopupScript, renderEntityFieldRow, renderEntityNameField, renderEntityFormSection, type EntityPopupConfig } from '../lib/entity-popup';

const appProfiles = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appProfiles.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type Profile = typeof schema.priceProfiles.$inferSelect;

function dollarsFromCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

appProfiles.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const { q, sort, dir } = readListParams(
    qs,
    ['name', 'wage', 'created'] as const,
    ['created', 'desc'] as [string, SortDir]
  );

  const profileFilters: SQL[] = [eq(schema.priceProfiles.orgId, orgId)];
  if (q) {
    const qPattern = `%${q}%`;
    profileFilters.push(sql`(${schema.priceProfiles.name} LIKE ${qPattern})`);
  }
  const defaultOnly = qs.get('default') === '1';
  if (defaultOnly) profileFilters.push(eq(schema.priceProfiles.isDefault, true));

  // Sort: most-recently-updated by default. Always pin the default
  // profile to the top of the list (it's what the calculator uses).
  let orderBy: SQL[] = [asc(schema.priceProfiles.isDefault), desc(schema.priceProfiles.updatedAt)];
  if (sort === 'name') {
    orderBy = [asc(schema.priceProfiles.isDefault), dir === 'desc' ? desc(schema.priceProfiles.name) : asc(schema.priceProfiles.name)];
  } else if (sort === 'wage') {
    orderBy = [asc(schema.priceProfiles.isDefault), dir === 'desc' ? desc(schema.priceProfiles.wagePerHourCents) : asc(schema.priceProfiles.wagePerHourCents)];
  } else if (sort === 'created') {
    orderBy = [asc(schema.priceProfiles.isDefault), dir === 'desc' ? desc(schema.priceProfiles.createdAt) : asc(schema.priceProfiles.createdAt)];
  }

  const profiles = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(...profileFilters))
    .orderBy(...orderBy);

  // The profile-list row HTML. Each card has data-entity-card="profile"
  // + data-entity-id + data-entity-* attrs so the popup script can
  // hydrate the popup body from the source card.
  const profileRows = profiles.length === 0
    ? `<div class="table-empty" style="padding:24px 8px 8px;">
        <h2 style="margin:0 0 8px;font-size:20px;">No profiles yet</h2>
        <p style="margin:0 0 20px;">A price profile drives the calculator. Create one to start bidding.</p>
      </div>`
    : profiles.map((p) => {
        const tasks = Object.entries(p.productivity || {});
        const tasksJson = JSON.stringify(tasks.map(([task, rate]) => ({ task, rate: Number(rate) })));
        const wageDollars = (p.wagePerHourCents / 100).toFixed(2);
        const consumablesDollars = (p.consumablesPerSqftCents / 100).toFixed(2);
        // Productivity text: comma-separated task/rate pairs
        const tasksText = tasks.map(([t, r]) => `${t}: ${r}`).join(', ');
        return `
          <li class="profile-list-card prospect-card no-status" data-entity-card="profile" data-entity-id="${escape(p.id)}"
              data-entity-name="${escape(p.name)}"
              data-entity-wage="${escape(wageDollars)}"
              data-entity-overhead="${p.overheadPct}"
              data-entity-profit="${p.profitPct}"
              data-entity-consumables="${escape(consumablesDollars)}"
              data-entity-is-default="${p.isDefault ? '1' : '0'}"
              data-profile-tasks='${escape(tasksJson)}'>
            <div class="profile-list-name-row">
              <span class="profile-list-pill">${escape(p.name)}</span>
              ${p.isDefault ? '<span class="profile-list-default">DEFAULT</span>' : ''}
            </div>
            <div class="profile-list-rows">
              <div class="profile-list-row"><span class="profile-list-label">Wage:</span><span class="profile-list-value">${dollarsFromCents(p.wagePerHourCents)}<span class="profile-list-unit">/hr</span></span></div>
              <div class="profile-list-row"><span class="profile-list-label">Overhead:</span><span class="profile-list-value">${p.overheadPct}<span class="profile-list-unit">%</span></span></div>
              <div class="profile-list-row"><span class="profile-list-label">Profit:</span><span class="profile-list-value">${p.profitPct}<span class="profile-list-unit">%</span></span></div>
              <div class="profile-list-row"><span class="profile-list-label">Consumables:</span><span class="profile-list-value">${dollarsFromCents(p.consumablesPerSqftCents)}<span class="profile-list-unit">/sqft</span></span></div>
            </div>
            <div class="profile-list-tasks" data-popup="profile-tasks">${escape(tasksText) || '<span class="muted">No productivity rates</span>'}</div>
            <button type="button" class="prospect-card-link" aria-label="View ${escape(p.name)}"></button>
          </li>`;
      }).join('');

  // Productivity sub-section content. The view-mode body shows
  // the task list as a read-only list (the per-task rates are
  // not inline-editable in v1 — editing productivity is a
  // separate "Edit productivity" action that opens a fuller
  // sub-form in a future PR). The create mode shows the same
  // list of inputs as the previous /app/profiles?new=1 form.
  const productivityContent = (tasks: Array<{ task: string; rate: number }>) => tasks.map((t, i) => `
    <div class="productivity-row" data-pf-row>
      <input type="text" data-pf-field="task" name="tasks[${i}][task]" placeholder="Task (e.g. office)" value="${escape(t.task)}" />
      <input type="number" data-pf-field="rate" name="tasks[${i}][rate]" placeholder="sqft/hr" min="1" step="1" value="${t.rate}" />
      <span class="profile-form-suffix">sqft/hr</span>
      <button type="button" class="profile-form-remove" data-pf-action="remove" aria-label="Remove task">×</button>
    </div>
  `).join('');

  // Default tasks shown in the create form (matches the previous
  // /app/profiles?new=1 defaults).
  const defaultProductivity = [
    { task: 'office', rate: 2500 },
    { task: 'restroom', rate: 800 },
    { task: 'general', rate: 1500 },
  ];

  // Popup config. The same form-parity structure for both
  // view + create modes. Productivity lives in a form-section
  // (its own border-top + label + hint) below the form-grid.
  const profilePopupConfig: EntityPopupConfig = {
    entityName: 'profile',
    queryParam: 'profile',
    apiPrefix: '/api/profiles',
    supportsCreate: true,
    renderBody: ({ mode }) => {
      if (mode === 'create') {
        return `
          <form class="entity-popup-create-form" id="profile-create-form" data-entity-popup-form>
            ${renderEntityNameField({ defaultValue: '', placeholder: 'e.g. Standard', maxLength: 100, required: true })}
            <div class="form-grid">
              ${renderEntityFieldRow({ field: 'wage', label: 'Wage', inputType: 'number', defaultValue: '22.50', suffix: '$/hr' })}
              ${renderEntityFieldRow({ field: 'overhead', label: 'Overhead', inputType: 'number', defaultValue: '20', suffix: '%' })}
              ${renderEntityFieldRow({ field: 'profit', label: 'Profit', inputType: 'number', defaultValue: '15', suffix: '%' })}
              ${renderEntityFieldRow({ field: 'consumables', label: 'Consumables', inputType: 'number', defaultValue: '0.02', suffix: '$/sqft' })}
            </div>
            <div class="form-section">
              <div class="form-section-label">Productivity</div>
              <div class="form-section-hint">Drives the bid calculator: hours = sqft ÷ rate.</div>
              <div class="productivity-grid" data-pf-list>
                ${productivityContent(defaultProductivity)}
              </div>
              <button type="button" class="profile-form-add" data-pf-action="add">+ Add task rate</button>
            </div>
            <div class="form-footer">
              <label class="profile-form-default" style="display:flex;align-items:center;gap:8px;">
                <input type="checkbox" name="isDefault" value="true" />
                <span>Set as org default</span>
              </label>
              <div class="form-footer-right">
                <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                <button type="submit" class="btn-amber">Create profile</button>
              </div>
            </div>
          </form>
        `;
      }
      // View mode — the same form-row structure, the productivity
      // is read-only (the per-task rates are shown in a list).
      return `
        <div data-form-mode="view">
          ${renderEntityNameField({ value: '' })}
          <div class="form-grid">
            ${renderEntityFieldRow({ field: 'wage', label: 'Wage', value: '', suffix: '$/hr' })}
            ${renderEntityFieldRow({ field: 'overhead', label: 'Overhead', value: '', suffix: '%' })}
            ${renderEntityFieldRow({ field: 'profit', label: 'Profit', value: '', suffix: '%' })}
            ${renderEntityFieldRow({ field: 'consumables', label: 'Consumables', value: '', suffix: '$/sqft' })}
          </div>
          <div class="form-section">
            <div class="form-section-label">Productivity</div>
            <div class="form-section-hint">Drives the bid calculator: hours = sqft ÷ rate.</div>
            <ul class="profile-productivity-list" data-popup="profile-productivity"></ul>
          </div>
          <div class="form-footer">
            <label class="profile-form-default" style="display:flex;align-items:center;gap:8px;">
              <input type="checkbox" name="isDefault" value="true" data-entity-field="is-default" />
              <span>Set as org default</span>
            </label>
            <div class="form-footer-right">
              <button type="button" class="btn btn-ghost" data-action="set-default">Set default</button>
              <button type="button" class="btn btn-ghost" style="color:var(--danger);" data-action="delete">Delete</button>
            </div>
          </div>
        </div>
      `;
    },
    renderActions: () => '',
  };

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${profiles.length} ${profiles.length === 1 ? 'profile' : 'profiles'}</span>
          <h1>Price Profiles</h1>
          <p class="page-sub">Tune the calculator. Wage, overhead, profit, productivity by task.</p>
        </div>
        <a class="btn btn-primary" href="#" data-entity-new="profile">+ New profile</a>
      </div>

      ${renderTabSubnav(c.req.path, [
        { href: '/app/pipeline', label: 'Pipeline' },
        { href: '/app/pipeline/bids', label: 'Bids' },
        { href: '/app/pipeline/customers', label: 'Customers' },
        { href: '/app/pipeline/prospects', label: 'Prospects' },
        { href: '/app/pipeline/profiles', label: 'Profiles' },
        { href: '/app/pipeline/lost', label: 'Lost' },
      ])}

      <div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">${profiles.length === 1 ? '1 profile' : profiles.length + ' profiles'}</h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            <a class="filter-link${defaultOnly ? '' : ' active'}" href="/app/profiles">All</a>
            <a class="filter-link${defaultOnly ? ' active' : ''}" href="/app/profiles?default=1">Default only</a>
          </div>
          ${sharedSortDropdown(qs, '/app/profiles', [
            { value: 'created-desc', label: 'Newest first' },
            { value: 'created-asc', label: 'Oldest first' },
            { value: 'name-asc', label: 'Name A–Z' },
            { value: 'name-desc', label: 'Name Z–A' },
            { value: 'wage-desc', label: 'Highest wage' },
            { value: 'wage-asc', label: 'Lowest wage' },
          ], 'created-desc')}
          ${searchForm(qs, '/app/profiles', { placeholder: 'Search profile name…' })}
        </div>
        <ul class="prospect-list" id="profile-list" aria-label="Profiles">
          ${profileRows}
        </ul>
      </div>
    </div>

    ${renderEntityPopup(profilePopupConfig)}

    <style>
      /* Productivity sub-section list (view mode). Same row layout
         as the per-customer buildings widget — cream rounded
         list items, name + meta. The view-mode is read-only; the
         create-mode uses the .productivity-grid below. */
      .profile-productivity-list {
        list-style: none; padding: 0; margin: 0;
        display: flex; flex-direction: column; gap: 6px;
      }
      .profile-productivity-item {
        display: flex; align-items: baseline; gap: 12px;
        padding: 8px 12px;
        background: rgba(255, 255, 255, 0.6);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 10px;
        font-size: 14px;
      }
      .profile-productivity-task {
        font-weight: 500; color: var(--ink);
        flex: 1; min-width: 0;
        text-transform: capitalize;
      }
      .profile-productivity-rate {
        font-size: 12px; color: rgba(0, 0, 0, 0.55);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        white-space: nowrap;
      }
    </style>

    <script>
      (function () {
        // Productivity list (view mode) — read from the source
        // card's data-profile-tasks JSON attribute.
        document.addEventListener('entity-popup-opened', function (ev) {
          var detail = ev.detail || {};
          if (detail.mode === 'create') return;
          var card = detail.card;
          if (!card) return;
          var tasksJson = card.getAttribute('data-profile-tasks') || '[]';
          var tasks = [];
          try { tasks = JSON.parse(tasksJson); } catch (e) {}
          var list = document.querySelector('.entity-popup-card [data-popup="profile-productivity"]');
          if (list) {
            if (tasks.length === 0) {
              list.innerHTML = '<li class="profile-productivity-item"><span class="profile-productivity-task muted">No productivity rates.</span></li>';
            } else {
              list.innerHTML = tasks.map(function (t) {
                return '<li class="profile-productivity-item">' +
                  '<span class="profile-productivity-task">' + escape(t.task) + '</span>' +
                  '<span class="profile-productivity-rate">' + t.rate + ' sqft/hr</span>' +
                '</li>';
              }).join('');
            }
          }
          // Set the default checkbox state
          var defaultCb = document.querySelector('.entity-popup-card input[data-entity-field="is-default"]');
          if (defaultCb) {
            defaultCb.checked = card.getAttribute('data-entity-is-default') === '1';
            defaultCb.disabled = card.getAttribute('data-entity-is-default') === '1';
          }
        });

        // Create form submit (delegated; form lives inside the popup)
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#profile-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            var oldText = submitBtn.textContent;
            submitBtn.textContent = 'Creating…';
          }
          // Collect productivity rows
          var tasks = [];
          form.querySelectorAll('[data-pf-row]').forEach(function (row) {
            var task = row.querySelector('[data-pf-field="task"]').value.trim();
            var rate = Number(row.querySelector('[data-pf-field="rate"]').value);
            if (task && rate > 0) tasks.push({ task: task, rate: rate });
          });
          var productivity = {};
          tasks.forEach(function (t) { productivity[t.task] = t.rate; });
          var body = {
            name: form.querySelector('input[name="name"]').value.trim(),
            wagePerHourCents: Math.round(Number(form.querySelector('input[name="wage"]').value) * 100),
            overheadPct: Number(form.querySelector('input[name="overhead"]').value),
            profitPct: Number(form.querySelector('input[name="profit"]').value),
            consumablesPerSqftCents: Math.round(Number(form.querySelector('input[name="consumables"]').value) * 100),
            productivity: productivity,
            isDefault: form.querySelector('input[name="isDefault"]')?.checked || false,
          };
          try {
            var res = await fetch('/api/profiles', {
              method: 'POST', credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
            });
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              if (window.tidyToast) tidyToast('Profile created', 'success');
              var newId = (data && data.profile && data.profile.id) || '';
              var target = '/app/pipeline/profiles' + (newId ? '?profile=' + encodeURIComponent(newId) : '');
              setTimeout(function () {
                window.location.href = target + (target.indexOf('?') === -1 ? '?' : '&') + 'b=' + Date.now();
              }, 400);
            } else {
              if (window.tidyToast) tidyToast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            }
          } catch (err) {
            if (window.tidyToast) tidyToast('Network error', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
          }
        });

        // Delete + set-default actions (view mode)
        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (btn && !btn.closest('.entity-popup-card')) return; // ignore list-row delete
          if (btn) {
            var popup = document.querySelector('.entity-popup[aria-hidden="false"]');
            if (!popup) return;
            var id = popup.getAttribute('data-entity-id') || '';
            if (!id) {
              var sp = new URLSearchParams(window.location.search);
              id = sp.get('profile') || '';
            }
            if (!id) return;
            if (!confirm('Delete this profile? Bids using it will fall back to the org default.')) return;
            btn.disabled = true;
            try {
              var res = await fetch('/api/profiles/' + encodeURIComponent(id), {
                method: 'DELETE', credentials: 'include',
                headers: { 'content-type': 'application/json' },
              });
              if (res.ok) {
                if (window.tidyToast) tidyToast('Profile deleted', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/profiles?b=' + Date.now(); }, 400);
              } else {
                var d = await res.json().catch(function () { return {}; });
                if (window.tidyToast) tidyToast(d.message || 'Failed', 'error');
                btn.disabled = false;
              }
            } catch (err) {
              if (window.tidyToast) tidyToast('Network error', 'error');
              btn.disabled = false;
            }
            return;
          }
          var setBtn = e.target.closest('[data-action="set-default"]');
          if (setBtn) {
            var popup2 = document.querySelector('.entity-popup[aria-hidden="false"]');
            if (!popup2) return;
            var id2 = popup2.getAttribute('data-entity-id') || '';
            if (!id2) {
              var sp2 = new URLSearchParams(window.location.search);
              id2 = sp2.get('profile') || '';
            }
            if (!id2) return;
            setBtn.disabled = true;
            try {
              var res2 = await fetch('/api/profiles/' + encodeURIComponent(id2) + '/default', {
                method: 'POST', credentials: 'include',
                headers: { 'content-type': 'application/json' },
              });
              if (res2.ok) {
                if (window.tidyToast) tidyToast('Set as default', 'success');
                setTimeout(function () { window.location.href = '/app/pipeline/profiles?profile=' + encodeURIComponent(id2) + '&b=' + Date.now(); }, 400);
              } else {
                var d2 = await res2.json().catch(function () { return {}; });
                if (window.tidyToast) tidyToast(d2.message || 'Failed', 'error');
                setBtn.disabled = false;
              }
            } catch (err) {
              if (window.tidyToast) tidyToast('Network error', 'error');
              setBtn.disabled = false;
            }
          }
        });

        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
      })();
    </script>
    ${entityPopupScript(profilePopupConfig)}
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Price Profiles · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appProfiles;
