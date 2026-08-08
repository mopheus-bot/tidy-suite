/**
 * /app/profiles — Price profile list + create + edit (inline).
 *
 * Server-rendered HTML. Each profile row expands into an edit form when
 * "Edit" is clicked. There's a "+ New profile" button that shows an inline
 * create form. Set-default and delete are inline buttons.
 */
import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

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
        <button type="button" class="btn-remove" data-pf-action="remove" aria-label="Remove task">×</button>
      </div>
    `).join('');

  return `
    <form class="card" data-profile-form="${opts.mode}" data-action="${escape(action)}" data-mode="${opts.mode}" style="margin-top:24px;">
      <div class="profile-grid">
        <div class="field">
          <label>Name</label>
          <input type="text" name="name" required maxlength="100" placeholder="e.g. Daytime commercial" value="${escape(name)}" />
        </div>
        <div class="field">
          <label>Wage ($/hr)</label>
          <input type="number" name="wageDollars" min="0" step="0.01" value="${(wage / 100).toFixed(2)}" />
          <span class="field-hint">e.g. 22.50 for $22.50/hr</span>
        </div>
        <div class="field">
          <label>Overhead %</label>
          <input type="number" name="overheadPct" min="0" max="100" step="1" value="${overhead}" />
        </div>
        <div class="field">
          <label>Profit %</label>
          <input type="number" name="profitPct" min="0" max="100" step="1" value="${profit}" />
        </div>
        <div class="field">
          <label>Consumables (¢/sqft)</label>
          <input type="number" name="consumablesCents" min="0" step="1" value="${consumables}" />
          <span class="field-hint">cents per square foot</span>
        </div>
        <div class="field" style="justify-content:flex-end;">
          <label style="display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-family:inherit;font-size:14px;color:var(--paper);">
            <input type="checkbox" name="isDefault" value="true"${isDefault ? ' checked' : ''} style="width:auto;margin:0;" />
            Set as org default
          </label>
        </div>
      </div>

      <div class="field" style="margin-top:8px;">
        <label>Productivity rates (sqft/hour by task)</label>
        <span class="field-hint">Drives the bid calculator: hours = sqft ÷ rate.</span>
        <div class="productivity-grid" data-pf-list>
          ${productivityRows}
        </div>
        <button type="button" class="add-row" data-pf-action="add">+ Add task rate</button>
      </div>

      <div style="margin-top:24px;display:flex;gap:8px;align-items:center;">
        <button type="submit" class="btn btn-primary">${escape(submitLabel)}</button>
        <button type="button" class="btn btn-ghost" data-pf-action="cancel">Cancel</button>
        <span class="field-hint" data-pf-status></span>
      </div>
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

  const profiles = await db
    .select()
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, orgId))
    .orderBy(asc(schema.priceProfiles.isDefault), asc(schema.priceProfiles.name));

  const showCreate = c.req.query('new') === '1';
  const editId = c.req.query('edit');

  const profileRows = profiles.length === 0
    ? `<div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">No profiles yet</h2>
        <p style="margin:0 0 20px;">A price profile drives the calculator. Create one to start bidding.</p>
      </div>`
    : profiles.map((p) => {
        const tasks = Object.keys(p.productivity);
        const editForm = editId === p.id ? renderProfileForm({ mode: 'edit', profile: p }) : '';
        return `
          <div class="card" style="margin-bottom:12px;" data-profile-id="${escape(p.id)}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <h3 style="font-size:18px;margin:0;">${escape(p.name)}</h3>
                  ${p.isDefault ? '<span class="badge badge-viewed" style="background:rgba(212,160,85,0.18);color:var(--amber);">DEFAULT</span>' : ''}
                </div>
                <div class="card-sub" style="margin-top:6px;">
                  <span class="mono">${dollarsFromCents(p.wagePerHourCents)}/hr</span>
                  · ${p.overheadPct}% overhead
                  · ${p.profitPct}% profit
                  · ${dollarsFromCents(p.consumablesPerSqftCents)}/sqft consumables
                  · ${tasks.length} task rate${tasks.length === 1 ? '' : 's'}
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <a class="btn btn-sm" href="/app/profiles?edit=${encodeURIComponent(p.id)}">Edit</a>
                ${p.isDefault ? '' : `<button class="btn btn-sm" data-action="set-default" data-id="${escape(p.id)}">Set default</button>`}
                <button class="btn btn-sm btn-danger" data-action="delete" data-id="${escape(p.id)}">Delete</button>
              </div>
            </div>
            ${editForm}
          </div>
        `;
      }).join('');

  const createForm = showCreate ? renderProfileForm({ mode: 'create' }) : '';

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${profiles.length} ${profiles.length === 1 ? 'profile' : 'profiles'}</span>
          <h1>Price profiles</h1>
          <p class="page-sub">Tune the calculator. Wage, overhead, profit, productivity by task.</p>
        </div>
        <a class="btn btn-primary" href="/app/profiles?new=1">+ New profile</a>
      </div>

      ${createForm}
      ${profileRows}
    </div>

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
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Price profiles · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Profiles' })),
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
