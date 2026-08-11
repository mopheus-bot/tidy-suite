/**
 * /app/profiles — Price profile list + create + edit (inline).
 *
 * Server-rendered HTML. Each profile row expands into an edit form when
 * "Edit" is clicked. There's a "+ New profile" button that shows an inline
 * create form. Set-default and delete are inline buttons.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, sortDropdown as sharedSortDropdown, type SortDir } from '../lib/list';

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

function renderProfileForm(opts: {
  mode: 'create' | 'edit';
  profile?: Profile;
}): string {
  const p = opts.profile;
  const name = p?.name ?? '';
  const wage = p?.wagePerHourCents ?? 2250;
  const overhead = p?.overheadPct ?? 20;
  const profit = p?.profitPct ?? 15;
  const consumables = p?.consumablesPerSqftCents ?? 2;
  const productivity = p?.productivity ?? { office: 2500, restroom: 800, general: 1500 };
  const isDefault = p?.isDefault ?? false;
  const action = opts.mode === 'create' ? '/app/profiles' : `/app/profiles/${p!.id}`;
  const submitLabel = opts.mode === 'create' ? 'Create profile' : 'Save changes';

  // Render the productivity rows.
  const productivityRows = Object.entries(productivity)
    .map(([task, sqftPerHour]) => `
      <div class="productivity-row">
        <input type="text" data-pf-field="task" placeholder="Task (e.g. office)" value="${escape(task)}" />
        <input type="number" data-pf-field="rate" placeholder="sqft/hr" min="1" step="1" value="${sqftPerHour}" />
        <span class="profile-form-suffix">sqft/hr</span>
        <button type="button" class="profile-form-remove" data-pf-action="remove" aria-label="Remove task">×</button>
      </div>
    `).join('');

  return `
    <form class="profile-form-card" data-profile-form="${opts.mode}" data-action="${escape(action)}" data-mode="${opts.mode}">
      <input type="text" name="name" required maxlength="100" class="profile-form-name" placeholder="e.g. Standard" value="${escape(name)}" />

      <div class="profile-form-rows">
        <div class="profile-form-row">
          <label>Wage:</label>
          <input type="number" name="wageDollars" min="0" step="0.01" value="${(wage / 100).toFixed(2)}" />
          <span class="profile-form-suffix">$/hr</span>
        </div>
        <div class="profile-form-row">
          <label>Overhead:</label>
          <input type="number" name="overheadPct" min="0" max="100" step="1" value="${overhead}" />
          <span class="profile-form-suffix">%</span>
        </div>
        <div class="profile-form-row">
          <label>Profit:</label>
          <input type="number" name="profitPct" min="0" max="100" step="1" value="${profit}" />
          <span class="profile-form-suffix">%</span>
        </div>
        <div class="profile-form-row">
          <label>Consumables:</label>
          <input type="number" name="consumablesCents" min="0" step="1" value="${consumables}" />
          <span class="profile-form-suffix">¢/sqft</span>
        </div>
      </div>

      <div class="profile-form-section">
        <label class="profile-form-section-label">Productivity (sqft/hr by task)</label>
        <span class="profile-form-section-hint">Drives the bid calculator: hours = sqft ÷ rate.</span>
        <div class="productivity-grid" data-pf-list>
          ${productivityRows}
        </div>
        <button type="button" class="profile-form-add" data-pf-action="add">+ Add task rate</button>
      </div>

      <div class="profile-form-footer">
        <label class="profile-form-default">
          <input type="checkbox" name="isDefault" value="true"${isDefault ? ' checked' : ''} />
          <span>Set as org default</span>
        </label>
        <div class="profile-form-actions">
          <button type="button" class="profile-form-cancel" data-pf-action="cancel">Cancel</button>
          <button type="submit" class="btn-amber">${escape(submitLabel)}</button>
        </div>
      </div>
      <span class="profile-form-status" data-pf-status></span>
    </form>
  `;
}

appProfiles.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  // Default sort: most recent (locked 2026-08-10). Default profile
  // first is a sticky constraint (the calculator needs to find a
  // default), so we always secondary-sort by isDefault desc.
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
  // isDefault filter (locked 2026-08-10 — surfaced as ?default=1)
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

  const showCreate = c.req.query('new') === '1';
  const editId = c.req.query('edit');

  const profileRows = profiles.length === 0
    ? `<div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">No profiles yet</h2>
        <p style="margin:0 0 20px;">A price profile drives the calculator. Create one to start bidding.</p>
      </div>`
    : profiles.map((p) => {
        const tasks = Object.entries(p.productivity);
        const tasksSerialized = JSON.stringify(tasks.map(([task, rate]) => ({ task, rate })));
        const editForm = editId === p.id ? renderProfileForm({ mode: 'edit', profile: p }) : '';
        return `
          <div class="profile-list-card" data-profile-id="${escape(p.id)}"
               data-profile-name="${escape(p.name)}"
               data-profile-wage="${dollarsFromCents(p.wagePerHourCents).replace(/[$,]/g, '')}"
               data-profile-overhead="${p.overheadPct}"
               data-profile-profit="${p.profitPct}"
               data-profile-consumables="${(p.consumablesPerSqftCents / 100).toFixed(2)}"
               data-profile-tasks='${escape(tasksSerialized)}'>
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
            <div class="profile-list-actions">
              <a class="profile-list-action" href="/app/profiles?edit=${encodeURIComponent(p.id)}" data-action="edit" aria-label="Edit ${escape(p.name)}">Edit</a>
              ${p.isDefault ? '' : `<button type="button" class="profile-list-action" data-action="set-default" data-id="${escape(p.id)}" aria-label="Set ${escape(p.name)} as default">Set default</button>`}
              <button type="button" class="profile-list-action profile-list-action-danger" data-action="delete" data-id="${escape(p.id)}" aria-label="Delete ${escape(p.name)}">Delete</button>
            </div>
            <button type="button" class="profile-list-card-link" data-profile-view aria-label="View ${escape(p.name)}"></button>
          </div>
          ${editForm}
        `;
      }).join('');

  const createForm = showCreate ? renderProfileForm({ mode: 'create' }) : '';

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${showCreate ? 'New profile' : profiles.length + ' ' + (profiles.length === 1 ? 'profile' : 'profiles')}</span>
          <h1>${showCreate ? 'New price profile' : 'Price Profiles'}</h1>
          ${showCreate ? '' : '<p class="page-sub">Tune the calculator. Wage, overhead, profit, productivity by task.</p>'}
        </div>
        ${showCreate
          ? '<a class="btn btn-ghost" href="/app/profiles">← Back to profiles</a>'
          : '<a class="btn btn-primary" href="/app/profiles?new=1">+ New profile</a>'}
      </div>

      ${showCreate ? createForm : `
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
      </div>
      ${profileRows}
      `}
    </div>

    <style>
      /* --- Price-profile form card (matches the Price Profiles dashboard image) --- */
      .profile-form-card {
        position: relative;
        width: 100%;
        max-width: 640px;
        margin: 32px auto;
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 20px;
        padding: 40px 48px;
        box-shadow:
          0 0 90px 24px rgba(167, 139, 250, 0.4),
          0 24px 64px rgba(0, 0, 0, 0.55);
        display: flex; flex-direction: column;
      }
      .profile-form-name {
        display: block;
        width: 100%;
        background: rgba(167, 139, 250, 0.22);
        color: #5a2ca0;
        border: 0;
        border-radius: 999px;
        padding: 14px 28px;
        font-size: 22px;
        font-weight: 500;
        text-align: center;
        font-family: 'Fraunces', Georgia, serif;
        margin: 0 0 24px;
        outline: none;
        text-transform: capitalize;
      }
      .profile-form-name::placeholder { color: rgba(90, 44, 160, 0.4); font-style: italic; }
      .profile-form-name:focus {
        background: rgba(167, 139, 250, 0.32);
        box-shadow: 0 0 0 3px rgba(167, 139, 250, 0.25);
      }
      .profile-form-rows { margin: 0 0 20px; }
      .profile-form-row {
        display: grid;
        grid-template-columns: 1fr 160px 60px;
        align-items: center;
        gap: 16px;
        padding: 16px 0;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .profile-form-row:last-of-type { border-bottom: 0; }
      .profile-form-row label {
        font-size: 18px; color: var(--ink);
        text-align: right;
        font-weight: 500;
      }
      .profile-form-row input {
        background: rgba(255, 255, 255, 0.75);
        border: 1px solid rgba(0, 0, 0, 0.1);
        border-radius: 999px;
        padding: 10px 18px;
        color: var(--ink);
        font-size: 17px;
        font-family: inherit;
        outline: none;
        width: 100%;
        text-align: left;
      }
      .profile-form-row input:focus {
        background: rgba(255, 255, 255, 0.95);
        border-color: #5a2ca0;
      }
      .profile-form-suffix {
        font-size: 15px; color: rgba(0, 0, 0, 0.55);
        font-weight: 500;
      }
      .profile-form-section {
        margin-top: 20px;
        padding-top: 20px;
        border-top: 1px solid rgba(0, 0, 0, 0.08);
      }
      .profile-form-section-label {
        display: block;
        font-size: 18px; color: var(--ink); font-weight: 500;
        margin: 0 0 4px; text-align: right;
      }
      .profile-form-section-hint {
        display: block;
        text-align: right;
        font-size: 13px; color: rgba(0, 0, 0, 0.5);
        margin-bottom: 14px;
      }
      .productivity-row {
        display: grid;
        grid-template-columns: 1fr 110px 70px 32px;
        gap: 10px;
        align-items: center;
        margin-bottom: 8px;
      }
      .productivity-row input {
        background: rgba(255, 255, 255, 0.75);
        border: 1px solid rgba(0, 0, 0, 0.1);
        border-radius: 999px;
        padding: 8px 14px;
        color: var(--ink);
        font-size: 14px;
        font-family: inherit;
        outline: none;
        width: 100%;
      }
      .productivity-row input:focus {
        background: rgba(255, 255, 255, 0.95);
        border-color: #5a2ca0;
      }
      .profile-form-add {
        background: transparent;
        border: 1px dashed rgba(0, 0, 0, 0.25);
        color: rgba(0, 0, 0, 0.6);
        border-radius: 999px;
        padding: 8px 16px;
        font-size: 14px; font-family: inherit;
        cursor: pointer;
        margin-top: 4px;
        transition: all 150ms ease;
      }
      .profile-form-add:hover {
        border-color: #5a2ca0;
        color: #5a2ca0;
        background: rgba(167, 139, 250, 0.08);
      }
      .profile-form-remove {
        background: transparent;
        border: 0;
        color: rgba(0, 0, 0, 0.35);
        font-size: 18px; line-height: 1;
        width: 24px; height: 24px;
        border-radius: 50%;
        cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        font-family: inherit;
        transition: background 150ms ease, color 150ms ease;
      }
      .profile-form-remove:hover { background: rgba(199, 90, 60, 0.15); color: var(--danger); }
      .profile-form-footer {
        margin-top: 24px;
        padding-top: 20px;
        border-top: 1px solid rgba(0, 0, 0, 0.08);
        display: flex; align-items: center; justify-content: space-between;
        gap: 16px; flex-wrap: wrap;
      }
      .profile-form-default {
        display: inline-flex; align-items: center; gap: 8px;
        font-size: 15px; color: var(--ink);
        cursor: pointer;
      }
      .profile-form-default input { width: auto; margin: 0; }
      .profile-form-actions {
        display: inline-flex; align-items: center; gap: 12px;
      }
      .profile-form-cancel {
        background: transparent;
        border: 0;
        color: rgba(0, 0, 0, 0.55);
        font-size: 15px;
        font-family: inherit;
        padding: 10px 16px;
        cursor: pointer;
        border-radius: 8px;
      }
      .profile-form-cancel:hover { color: var(--ink); }
      .profile-form-status { display: none; margin-top: 12px; color: rgba(0, 0, 0, 0.6); font-size: 14px; }
      .profile-form-status.show { display: block; }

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

      /* --- Price-profile list cards (compact version of the form/popup) --- */
      .profile-list-card {
        position: relative;
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 16px;
        padding: 22px 28px;
        margin-bottom: 16px;
        box-shadow:
          0 0 50px 12px rgba(167, 139, 250, 0.28),
          0 8px 24px rgba(0, 0, 0, 0.4);
        cursor: pointer;
        transition: transform 200ms ease, box-shadow 200ms ease;
      }
      .profile-list-card:hover,
      .profile-list-card:focus-visible {
        transform: translateY(-1px);
        box-shadow:
          0 0 60px 16px rgba(167, 139, 250, 0.4),
          0 12px 32px rgba(0, 0, 0, 0.5);
        outline: none;
      }
      /* Stretched-link overlay for the "view" action. Same pattern as
         .prospect-card-link in lib/page.ts — a transparent button that
         covers the whole card so the card itself doesn't need
         role="button" (which would nest the Edit / Set default / Delete
         controls). a11y-sweep 2026-08-11 pass 2. */
      .profile-list-card-link {
        position: absolute;
        inset: 0;
        z-index: 1;
        background: transparent;
        border: 0;
        padding: 0;
        margin: 0;
        cursor: pointer;
        border-radius: inherit;
        color: transparent;
        font-size: 0;
        line-height: 0;
        text-indent: -9999px;
        overflow: hidden;
      }
      .profile-list-card-link:focus-visible {
        outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
        outline-offset: 2px;
        box-shadow: 0 0 0 5px color-mix(in srgb, var(--primary) 22%, transparent);
      }
      .profile-list-actions { position: relative; z-index: 2; }
      .profile-list-name-row {
        display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
        margin-bottom: 14px;
      }
      .profile-list-pill {
        display: inline-flex; align-items: center;
        background: rgba(167, 139, 250, 0.22);
        color: #5a2ca0;
        border-radius: 999px;
        padding: 8px 18px;
        font-family: 'Fraunces', Georgia, serif;
        font-size: 18px; font-weight: 500;
        text-transform: capitalize;
      }
      .profile-list-default {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
        color: var(--amber);
        background: rgba(212, 160, 85, 0.18);
        padding: 4px 10px;
        border-radius: 999px;
      }
      .profile-list-rows {
        display: grid; grid-template-columns: 1fr 1fr;
        gap: 6px 32px;
      }
      .profile-list-row {
        display: flex; align-items: baseline; gap: 8px;
        font-size: 15px; color: var(--ink);
        padding: 4px 0;
      }
      .profile-list-label { color: var(--ink); opacity: 0.7; min-width: 100px; }
      .profile-list-value { font-weight: 500; }
      .profile-list-unit { opacity: 0.55; font-weight: 400; font-size: 13px; margin-left: 2px; }
      .profile-list-actions {
        margin-top: 14px;
        padding-top: 12px;
        border-top: 1px solid rgba(0, 0, 0, 0.08);
        display: flex; gap: 14px; flex-wrap: wrap;
      }
      .profile-list-action {
        background: transparent; border: 0;
        color: #5a2ca0;
        font-size: 13px; font-family: inherit;
        text-decoration: none;
        cursor: pointer;
        padding: 4px 0;
      }
      .profile-list-action:hover { text-decoration: underline; }
      .profile-list-action-danger { color: var(--danger); }
      .profile-list-action-danger:hover { color: var(--danger); }

      /* --- Price-profile popup (mirrors the customers popup + the price-profiles card) --- */
      .profile-popup {
        position: fixed; inset: 0; z-index: 1000;
        display: none;
        align-items: center; justify-content: center;
        padding: 24px;
      }
      .profile-popup[aria-hidden="false"] { display: flex; }
      .profile-popup-backdrop {
        position: absolute; inset: 0;
        background: rgba(0, 0, 0, 0.7);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
      }
      .profile-popup-card {
        position: relative;
        max-width: 640px; width: 100%;
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 20px;
        padding: 40px 44px;
        box-shadow:
          0 0 90px 24px rgba(167, 139, 250, 0.4),
          0 24px 64px rgba(0, 0, 0, 0.55);
        transform: scale(0.96); opacity: 0;
        transition: transform 200ms ease, opacity 200ms ease;
        display: flex; flex-direction: column;
      }
      .profile-popup[aria-hidden="false"] .profile-popup-card {
        transform: scale(1); opacity: 1;
      }
      .profile-popup-pill {
        display: block;
        width: 100%;
        background: rgba(167, 139, 250, 0.22);
        color: #5a2ca0;
        border-radius: 999px;
        padding: 14px 28px;
        font-size: 22px; font-weight: 500;
        text-align: center;
        font-family: 'Fraunces', Georgia, serif;
        margin: 0 0 24px;
        text-transform: capitalize;
      }
      .profile-popup-rows { margin: 0 0 20px; }
      .profile-popup-row {
        display: grid;
        grid-template-columns: 1fr 160px 60px;
        align-items: center;
        gap: 16px;
        padding: 14px 0;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .profile-popup-row:last-of-type { border-bottom: 0; }
      .profile-popup-row .profile-list-label { font-size: 17px; opacity: 0.85; }
      .profile-popup-value { font-size: 17px; font-weight: 500; text-align: left; }
      .profile-popup-tasks {
        margin-top: 16px;
        padding-top: 20px;
        border-top: 1px solid rgba(0, 0, 0, 0.08);
      }
      .profile-popup-tasks-label {
        display: block;
        font-size: 16px; font-weight: 500; color: var(--ink);
        margin: 0 0 10px; opacity: 0.85;
      }
      .profile-popup-tasks-list {
        list-style: none; padding: 0; margin: 0;
        display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px;
      }
      .profile-popup-tasks-list li {
        display: flex; justify-content: space-between;
        font-size: 15px; color: var(--ink);
        padding: 4px 0;
      }
      .profile-popup-tasks-list li .task-name { text-transform: capitalize; opacity: 0.85; }
      .profile-popup-tasks-list li .task-rate { font-weight: 500; }
      .profile-popup-tasks-list li .task-rate::after { content: ' sqft/hr'; font-size: 12px; opacity: 0.5; }
      .profile-popup-tasks-empty { color: rgba(0, 0, 0, 0.5); font-style: italic; font-size: 14px; }
      .profile-popup-close {
        position: absolute; top: 14px; right: 14px; z-index: 2;
        width: 32px; height: 32px;
        background: rgba(0, 0, 0, 0.55);
        border: 0; border-radius: 50%;
        color: var(--paper); font-size: 18px; line-height: 1;
        cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        font-family: inherit;
      }
      .profile-popup-close:hover { background: rgba(0, 0, 0, 0.75); }
    </style>

    <script>
      (function () {
        function escape(s) {
          return String(s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
          });
        }

        // Inline add/remove for productivity rows.
        document.addEventListener('click', function (e) {
          var t = e.target;
          if (!t) return;
          if (t.getAttribute('data-pf-action') === 'add') {
            var form = t.closest('[data-profile-form]');
            if (!form) return;
            var list = form.querySelector('[data-pf-list]');
            var row = document.createElement('div');
            row.className = 'productivity-row';
            row.innerHTML =
              '<input type="text" data-pf-field="task" placeholder="Task (e.g. window)" />' +
              '<input type="number" data-pf-field="rate" placeholder="sqft/hr" min="1" step="1" />' +
              '<button type="button" class="btn-remove" data-pf-action="remove" aria-label="Remove">×</button>';
            list.appendChild(row);
            row.querySelector('input').focus();
          } else if (t.getAttribute('data-pf-action') === 'remove') {
            var row2 = t.closest('.productivity-row');
            if (row2) row2.parentNode.removeChild(row2);
          } else if (t.getAttribute('data-pf-action') === 'cancel') {
            var form2 = t.closest('[data-profile-form]');
            if (!form2) return;
            if (form2.getAttribute('data-mode') === 'edit') {
              // Edit cancel: reload to drop the inline form.
              window.location.href = '/app/profiles';
            } else {
              // Create cancel: hide form, redirect to plain list.
              window.location.href = '/app/profiles';
            }
          }
        });

        // Collect productivity from the form.
        function collectProductivity(form) {
          var out = {};
          var rows = form.querySelectorAll('.productivity-row');
          rows.forEach(function (r) {
            var t = r.querySelector('[data-pf-field="task"]').value.trim();
            var rate = parseInt(r.querySelector('[data-pf-field="rate"]').value, 10) || 0;
            if (t && rate > 0) out[t] = rate;
          });
          return out;
        }

        // Wire up form submit.
        document.addEventListener('submit', async function (e) {
          var form = e.target;
          if (!form.matches || !form.matches('[data-profile-form]')) return;
          e.preventDefault();
          var status = form.querySelector('[data-pf-status]');
          var submitBtn = form.querySelector('button[type="submit"]');
          submitBtn.disabled = true;
          var oldText = submitBtn.textContent;
          submitBtn.textContent = 'Saving…';
          status.textContent = '';

          var wageDollars = parseFloat(form.querySelector('input[name="wageDollars"]').value) || 0;
          var body = {
            name: form.querySelector('input[name="name"]').value.trim(),
            wagePerHourCents: Math.round(wageDollars * 100),
            overheadPct: parseInt(form.querySelector('input[name="overheadPct"]').value, 10) || 0,
            profitPct: parseInt(form.querySelector('input[name="profitPct"]').value, 10) || 0,
            consumablesPerSqftCents: parseInt(form.querySelector('input[name="consumablesCents"]').value, 10) || 0,
            productivity: collectProductivity(form),
            isDefault: form.querySelector('input[name="isDefault"]').checked,
          };
          var mode = form.getAttribute('data-mode');
          var url = mode === 'create' ? '/api/profiles' : '/api/profiles/' + form.getAttribute('data-action').split('/').pop();
          var method = mode === 'create' ? 'POST' : 'PATCH';

          try {
            var res = await fetch(url, {
              method: method,
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            });
            var data = await res.json();
            if (!res.ok) {
              tidyToast(data.message || data.error || 'Save failed', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = oldText;
              return;
            }
            tidyToast(mode === 'create' ? 'Profile created' : 'Saved', 'success');
            setTimeout(function () { window.location.href = '/app/profiles'; }, 400);
          } catch (err) {
            tidyToast('Network error', 'error');
            submitBtn.disabled = false;
            submitBtn.textContent = oldText;
          }
        });

        // Per-row set-default / delete.
        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action]');
          if (!btn) return;
          var action = btn.getAttribute('data-action');
          var id = btn.getAttribute('data-id');
          if (!id) return;
          if (action === 'set-default') {
            btn.disabled = true;
            try {
              var res = await fetch('/api/profiles/' + id + '/default', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
              if (res.ok) {
                tidyToast('Default updated', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                var d = await res.json().catch(function () { return {}; });
                tidyToast(d.message || 'Failed', 'error');
                btn.disabled = false;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              btn.disabled = false;
            }
          } else if (action === 'delete') {
            if (!confirm('Delete this profile? This cannot be undone.')) return;
            btn.disabled = true;
            try {
              var res2 = await fetch('/api/profiles/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
              if (res2.ok) {
                tidyToast('Deleted', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                var d2 = await res2.json().catch(function () { return {}; });
                tidyToast(d2.message || 'Failed', 'error');
                btn.disabled = false;
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              btn.disabled = false;
            }
          }
        });
      })();

      // ----- Price-profile detail popup -----
      var profilePopup = document.getElementById('profilePopup');
      if (profilePopup) {
        var ppName = profilePopup.querySelector('[data-popup="name"]');
        var ppWage = profilePopup.querySelector('[data-popup="wage"]');
        var ppOverhead = profilePopup.querySelector('[data-popup="overhead"]');
        var ppProfit = profilePopup.querySelector('[data-popup="profit"]');
        var ppConsumables = profilePopup.querySelector('[data-popup="consumables"]');
        var ppTasks = profilePopup.querySelector('[data-popup="tasks"]');

        function showOrHidePopup(el, html) {
          if (html) { el.style.display = ''; el.innerHTML = html; }
          else { el.style.display = 'none'; el.innerHTML = ''; }
        }

        function openProfilePopup(card) {
          ppName.textContent = card.getAttribute('data-profile-name') || '';
          ppWage.innerHTML = '$' + (card.getAttribute('data-profile-wage') || '0') + '<span class="profile-list-unit">/hr</span>';
          ppOverhead.innerHTML = (card.getAttribute('data-profile-overhead') || '0') + '<span class="profile-list-unit">%</span>';
          ppProfit.innerHTML = (card.getAttribute('data-profile-profit') || '0') + '<span class="profile-list-unit">%</span>';
          ppConsumables.innerHTML = '$' + (card.getAttribute('data-profile-consumables') || '0') + '<span class="profile-list-unit">/sqft</span>';

          try {
            var tasks = JSON.parse(card.getAttribute('data-profile-tasks') || '[]');
          } catch (e) { var tasks = []; }
          if (tasks.length === 0) {
            showOrHidePopup(ppTasks, '<span class="profile-popup-tasks-empty">No task rates set.</span>');
          } else {
            showOrHidePopup(ppTasks,
              '<span class="profile-popup-tasks-label">Productivity (sqft/hr by task)</span>' +
              '<ul class="profile-popup-tasks-list">' +
              tasks.map(function (t) {
                return '<li><span class="task-name">' + escape(t.task) + '</span><span class="task-rate">' + escape(String(t.rate)) + '</span></li>';
              }).join('') +
              '</ul>'
            );
          }

          profilePopup.setAttribute('aria-hidden', 'false');
          var closeBtn = profilePopup.querySelector('.profile-popup-close');
          if (closeBtn) closeBtn.focus();
        }

        function closeProfilePopup() {
          profilePopup.setAttribute('aria-hidden', 'true');
        }

        // Card click → open popup. Skip if click landed on Edit / Set default / Delete.
        document.addEventListener('click', function (e) {
          if (e.target.closest('[data-action="edit"], [data-action="set-default"], [data-action="delete"]')) return;
          if (e.target.closest('[data-pf-action]')) return; // ignore form row buttons
          if (e.target.closest('[data-profile-view]')) return; // overlay button has its own handler
          var card = e.target.closest('.profile-list-card');
          if (!card) return;
          openProfilePopup(card);
        });

        // View-button click — also opens the popup. The overlay button
        // is a11y-sweep 2026-08-11 pass 2: provides keyboard focus
        // without nesting interactive controls inside the card.
        document.addEventListener('click', function (e) {
          var viewBtn = e.target.closest('[data-profile-view]');
          if (!viewBtn) return;
          var card = viewBtn.closest('.profile-list-card');
          if (card) openProfilePopup(card);
        });

        // Backdrop + close button + ESC
        profilePopup.addEventListener('click', function (e) {
          if (e.target.closest('[data-profile-popup-close]')) closeProfilePopup();
        });
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && profilePopup.getAttribute('aria-hidden') === 'false') closeProfilePopup();
        });
      }
    </script>

    <div class="profile-popup" id="profilePopup" aria-hidden="true" role="dialog" aria-modal="true" aria-labelledby="profilePopupName">
      <div class="profile-popup-backdrop" data-profile-popup-close></div>
      <div class="profile-popup-card">
        <button class="profile-popup-close" data-profile-popup-close aria-label="Close">×</button>
        <div class="profile-popup-pill" id="profilePopupName" data-popup="name"></div>
        <div class="profile-popup-rows">
          <div class="profile-popup-row">
            <span class="profile-list-label">Wage:</span>
            <span class="profile-popup-value" data-popup="wage"></span>
          </div>
          <div class="profile-popup-row">
            <span class="profile-list-label">Overhead:</span>
            <span class="profile-popup-value" data-popup="overhead"></span>
          </div>
          <div class="profile-popup-row">
            <span class="profile-list-label">Profit:</span>
            <span class="profile-popup-value" data-popup="profit"></span>
          </div>
          <div class="profile-popup-row">
            <span class="profile-list-label">Consumables:</span>
            <span class="profile-popup-value" data-popup="consumables"></span>
          </div>
        </div>
        <div class="profile-popup-tasks" data-popup="tasks"></div>
      </div>
    </div>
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

// POST /app/profiles — handles the no-JS form submission for create.
appProfiles.post('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const form = await c.req.formData();
  const name = String(form.get('name') ?? '').trim();
  const wageDollars = parseFloat(String(form.get('wageDollars') ?? '0')) || 0;
  const overheadPct = parseInt(String(form.get('overheadPct') ?? '0'), 10) || 0;
  const profitPct = parseInt(String(form.get('profitPct') ?? '0'), 10) || 0;
  const consumablesCents = parseInt(String(form.get('consumablesCents') ?? '0'), 10) || 0;
  const productivityJson = String(form.get('productivity') ?? '{}');
  let productivity: Record<string, number> = {};
  try { productivity = JSON.parse(productivityJson); } catch { /* ignore */ }

  if (!name) return c.text('name is required', 400);

  const id = crypto.randomUUID().replace(/-/g, '');
  const now = new Date();
  await db.insert(schema.priceProfiles).values({
    id,
    orgId,
    name,
    isDefault: false,
    wagePerHourCents: Math.round(wageDollars * 100),
    overheadPct,
    profitPct,
    productivity,
    consumablesPerSqftCents: consumablesCents,
    region: null,
    createdAt: now,
    updatedAt: now,
  });

  return c.redirect('/app/profiles', 303);
});

export default appProfiles;
