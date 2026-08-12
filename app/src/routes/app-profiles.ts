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
import { escape, renderShell, PIPELINE_SUBNAV, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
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
  //
  // Each row carries a 1-based index badge (`.pf-row-index`) so
  // the user can see at a glance how many tasks they've added,
  // and the form submit can re-key the names in order even
  // after reordering. Remove button deletes the row in place.
  const productivityContent = (tasks: Array<{ task: string; rate: number }>) => tasks.map((t, i) => `
    <div class="productivity-row" data-pf-row>
      <span class="pf-row-index" aria-hidden="true">${i + 1}</span>
      <input type="text" data-pf-field="task" name="tasks[${i}][task]" placeholder="Task (e.g. office)" value="${escape(t.task)}" maxlength="64" autocomplete="off" />
      <input type="number" data-pf-field="rate" name="tasks[${i}][rate]" placeholder="sqft/hr" min="1" step="1" value="${t.rate}" maxlength="6" inputmode="numeric" />
      <span class="profile-form-suffix">sqft/hr</span>
      <button type="button" class="profile-form-remove" data-pf-action="remove" aria-label="Remove task ${i + 1}">×</button>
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
  //
  // fieldMap translates the form-side field name (display-friendly,
  // units a human types) to the API-side field name (wire format,
  // integer cents) and applies a transform. The PATCH body uses
  // the API-side names. The view-mode span / card attribute keep
  // using the form-side names so the UI is unaffected.
  const profileFieldMap: NonNullable<EntityPopupConfig['fieldMap']> = {
    wage: {
      apiField: 'wagePerHourCents',
      // Form is dollars (e.g. "22.50"); API is integer cents (2250).
      // Return null on parse failure so the PATCH is aborted and
      // the input keeps focus for the user to fix.
      transform: (v) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.round(n * 100);
      },
    },
    overhead: {
      apiField: 'overheadPct',
      transform: (v) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.round(n);
      },
    },
    profit: {
      apiField: 'profitPct',
      transform: (v) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.round(n);
      },
    },
    consumables: {
      apiField: 'consumablesPerSqftCents',
      // Form is dollars per sqft (e.g. "0.02"); API is integer cents
      // per sqft (2). Same as wage but the typical magnitude is
      // tiny — round to nearest cent.
      transform: (v) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.round(n * 100);
      },
    },
  };
  const profilePopupConfig: EntityPopupConfig = {
    entityName: 'profile',
    queryParam: 'profile',
    apiPrefix: '/api/profiles',
    supportsCreate: true,
    fieldMap: profileFieldMap,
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
                <button type="submit" class="btn btn-cta">Create profile</button>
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

      ${PIPELINE_SUBNAV(c.req.path)}

      <div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">${profiles.length === 1 ? '1 profile' : profiles.length + ' profiles'}</h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            <a class="filter-link${defaultOnly ? '' : ' active'}" href="/app/pipeline/profiles">All</a>
            <a class="filter-link${defaultOnly ? ' active' : ''}" href="/app/pipeline/profiles?default=1">Default only</a>
          </div>
          ${sharedSortDropdown(qs, '/app/pipeline/profiles', [
            { value: 'created-desc', label: 'Newest first' },
            { value: 'created-asc', label: 'Oldest first' },
            { value: 'name-asc', label: 'Name A–Z' },
            { value: 'name-desc', label: 'Name Z–A' },
            { value: 'wage-desc', label: 'Highest wage' },
            { value: 'wage-asc', label: 'Lowest wage' },
          ], 'created-desc')}
          ${searchForm(qs, '/app/pipeline/profiles', { placeholder: 'Search profile name…' })}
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

      /* Create-mode productivity row. Same rounded-pill aesthetic
         as the rest of the form-row inputs. The task field takes
         the leading flex, the rate is a small fixed-width number
         input, the suffix is muted, and the remove button is a
         ghost icon on the trailing edge. */
      .productivity-grid {
        display: flex; flex-direction: column;
        gap: 8px;
        margin: 0 0 10px;
      }
      .productivity-row {
        display: flex; align-items: center; gap: 10px;
        padding: 6px;
        background: rgba(255, 255, 255, 0.55);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 12px;
        transition: border-color 150ms ease, background 150ms ease;
      }
      .productivity-row:focus-within {
        border-color: #5a2ca0;
        background: rgba(255, 255, 255, 0.85);
      }
      .productivity-row input[data-pf-field="task"] {
        flex: 1; min-width: 0;
        background: transparent;
        border: 0;
        padding: 8px 12px;
        font-size: 15px;
        color: var(--ink);
        font-family: inherit;
        outline: none;
        border-radius: 8px;
      }
      .productivity-row input[data-pf-field="task"]::placeholder {
        color: rgba(0, 0, 0, 0.35);
        font-style: italic;
      }
      .productivity-row input[data-pf-field="rate"] {
        flex: 0 0 110px;
        background: rgba(255, 255, 255, 0.85);
        border: 1px solid rgba(0, 0, 0, 0.1);
        border-radius: 999px;
        padding: 8px 14px;
        font-size: 15px;
        color: var(--ink);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        text-align: right;
        outline: none;
        transition: border-color 150ms ease, background 150ms ease;
      }
      .productivity-row input[data-pf-field="rate"]:focus {
        border-color: #5a2ca0;
        background: #fff;
      }
      .productivity-row input[data-pf-field="rate"]::-webkit-outer-spin-button,
      .productivity-row input[data-pf-field="rate"]::-webkit-inner-spin-button {
        -webkit-appearance: none; margin: 0;
      }
      .productivity-row .profile-form-suffix {
        font-size: 12px;
        color: rgba(0, 0, 0, 0.5);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        letter-spacing: 0.04em;
        white-space: nowrap;
        padding-right: 4px;
      }
      .profile-form-remove {
        flex: 0 0 32px;
        width: 32px; height: 32px;
        background: transparent;
        border: 1px solid transparent;
        color: rgba(0, 0, 0, 0.45);
        border-radius: 8px;
        font-size: 18px; line-height: 1;
        cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
      }
      .profile-form-remove:hover {
        background: rgba(199, 90, 60, 0.12);
        color: var(--danger);
        border-color: rgba(199, 90, 60, 0.25);
      }
      .profile-form-remove:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 1px;
      }
      .profile-form-add {
        background: transparent;
        border: 1px dashed rgba(0, 0, 0, 0.25);
        color: rgba(0, 0, 0, 0.6);
        font-size: 13px; font-weight: 500;
        padding: 8px 14px;
        border-radius: 10px;
        cursor: pointer;
        transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
      }
      .profile-form-add:hover {
        background: rgba(102, 51, 153, 0.06);
        border-color: var(--primary);
        color: var(--primary);
      }
      .profile-form-add:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 1px;
      }
      /* Number-stepper hint: small inline count badge so the user
         sees how many tasks they've added. */
      .productivity-row .pf-row-index {
        flex: 0 0 22px;
        height: 22px;
        font-size: 11px;
        color: rgba(0, 0, 0, 0.4);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        text-align: center;
        line-height: 22px;
        border-radius: 50%;
        background: rgba(0, 0, 0, 0.04);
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
          // Collect productivity rows. Skip empty rows (the user
          // added a row but hasn't typed anything yet). Reject
          // duplicate task names — the API stores productivity as
          // a map (task → rate) so duplicates would silently
          // overwrite and the user would only see the last one.
          var tasks = [];
          var seen = {};
          var dupTask = null;
          form.querySelectorAll('[data-pf-row]').forEach(function (row) {
            var task = row.querySelector('[data-pf-field="task"]').value.trim();
            var rate = Number(row.querySelector('[data-pf-field="rate"]').value);
            if (!task && !rate) return; // empty row, skip
            if (task) {
              if (seen[task.toLowerCase()]) {
                dupTask = task;
                return;
              }
              seen[task.toLowerCase()] = true;
            }
            if (task && rate > 0) tasks.push({ task: task, rate: rate });
          });
          if (dupTask) {
            if (window.tidyToast) tidyToast('Duplicate task name: ' + dupTask + ' — task names must be unique', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          if (tasks.length === 0) {
            if (window.tidyToast) tidyToast('Add at least one productivity task', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var productivity = {};
          tasks.forEach(function (t) { productivity[t.task] = t.rate; });
          // Client-side validation that mirrors the API checks in
          // /app/profiles (validateCreateBody). The user gets a
          // specific message instead of a generic "Failed" toast.
          var nameVal = form.querySelector('input[name="name"]').value.trim();
          if (nameVal.length === 0) {
            if (window.tidyToast) tidyToast('Profile name is required', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          if (nameVal.length > 100) {
            if (window.tidyToast) tidyToast('Profile name must be ≤ 100 characters', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var wageDollars = Number(form.querySelector('input[name="wage"]').value);
          if (!Number.isFinite(wageDollars) || wageDollars < 0) {
            if (window.tidyToast) tidyToast('Wage must be a non-negative number', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var overheadPct = Number(form.querySelector('input[name="overhead"]').value);
          if (!Number.isFinite(overheadPct) || overheadPct < 0 || overheadPct > 100) {
            if (window.tidyToast) tidyToast('Overhead must be 0–100%', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var profitPct = Number(form.querySelector('input[name="profit"]').value);
          if (!Number.isFinite(profitPct) || profitPct < 0 || profitPct > 100) {
            if (window.tidyToast) tidyToast('Profit must be 0–100%', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var consumablesDollars = Number(form.querySelector('input[name="consumables"]').value);
          if (!Number.isFinite(consumablesDollars) || consumablesDollars < 0) {
            if (window.tidyToast) tidyToast('Consumables must be a non-negative number', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
            return;
          }
          var body = {
            name: nameVal,
            wagePerHourCents: Math.round(wageDollars * 100),
            overheadPct: Math.round(overheadPct),
            profitPct: Math.round(profitPct),
            consumablesPerSqftCents: Math.round(consumablesDollars * 100),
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

        // Productivity row add/remove (create mode only). The
        // remove button is on each row; the add button is at the
        // bottom of the productivity grid. Re-index after every
        // mutation so the badges + name keys stay aligned.
        document.addEventListener('click', function (e) {
          var addBtn = e.target.closest('[data-pf-action="add"]');
          if (addBtn) {
            var grid = addBtn.parentElement.querySelector('[data-pf-list]');
            if (!grid) return;
            var i = grid.querySelectorAll('[data-pf-row]').length;
            // Cap at 32 tasks to keep the API payload sane and the
            // form usable. If the user hits the cap, show a hint.
            if (i >= 32) {
              if (window.tidyToast) tidyToast('Productivity list is capped at 32 tasks', 'warn');
              return;
            }
            var row = document.createElement('div');
            row.className = 'productivity-row';
            row.setAttribute('data-pf-row', '');
            row.innerHTML =
              '<span class="pf-row-index" aria-hidden="true">' + (i + 1) + '</span>' +
              '<input type="text" data-pf-field="task" name="tasks[' + i + '][task]" placeholder="Task (e.g. office)" maxlength="64" autocomplete="off" />' +
              '<input type="number" data-pf-field="rate" name="tasks[' + i + '][rate]" placeholder="sqft/hr" min="1" step="1" maxlength="6" inputmode="numeric" />' +
              '<span class="profile-form-suffix">sqft/hr</span>' +
              '<button type="button" class="profile-form-remove" data-pf-action="remove" aria-label="Remove task ' + (i + 1) + '">×</button>';
            grid.appendChild(row);
            // Focus the new task input for fast data entry.
            var ti = row.querySelector('input[data-pf-field="task"]');
            if (ti) ti.focus();
            return;
          }
          var rmBtn = e.target.closest('[data-pf-action="remove"]');
          if (rmBtn) {
            var row2 = rmBtn.closest('[data-pf-row]');
            if (!row2) return;
            var grid2 = row2.parentElement;
            var total = grid2.querySelectorAll('[data-pf-row]').length;
            // Don't let the user remove the last row — keeps the
            // affordance discoverable. Show a hint instead.
            if (total <= 1) {
              if (window.tidyToast) tidyToast('At least one task is required (clear the values to start over)', 'warn');
              return;
            }
            row2.remove();
            // Re-index badges + name keys + aria labels so the
            // form submit doesn't see gaps.
            var rows = grid2.querySelectorAll('[data-pf-row]');
            rows.forEach(function (r, idx) {
              var idx1 = idx + 1;
              var badge = r.querySelector('.pf-row-index');
              if (badge) badge.textContent = String(idx1);
              var taskInp = r.querySelector('input[data-pf-field="task"]');
              if (taskInp) taskInp.setAttribute('name', 'tasks[' + idx + '][task]');
              var rateInp = r.querySelector('input[data-pf-field="rate"]');
              if (rateInp) rateInp.setAttribute('name', 'tasks[' + idx + '][rate]');
              var rBtn = r.querySelector('button[data-pf-action="remove"]');
              if (rBtn) rBtn.setAttribute('aria-label', 'Remove task ' + idx1);
            });
            return;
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
