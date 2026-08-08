/**
 * /app/buildings — Building list + create (inline).
 *
 * Server-rendered HTML. List of buildings with name, address, sqft, # areas.
 * "+ New building" shows an inline form. Each row links to the building
 * detail (or just shows it inline). v0.5: list + create only.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';

const appBuildings = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBuildings.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appBuildings.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const { q, sort, dir } = readListParams(qs, ['name', 'address', 'segment', 'sqft', 'created'] as const, ['name', 'asc'] as const);

  // Pull all customers for the picker.
  const customers = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));

  // Pull all buildings with their area counts.
  const filters = [eq(schema.buildings.orgId, orgId)];
  if (q) {
    // Search across every visible text column — name, address, notes.
    // The search input lives in the same card as the table, and
    // operators expect the box to match anything they can see in the
    // row.
    filters.push(
      or(
        like(schema.buildings.name, `%${q}%`),
        like(schema.buildings.address, `%${q}%`),
        like(schema.buildings.notes, `%${q}%`),
      )!
    );
  }

  // Address sort uses the normalized zip_code column so rows cluster
  // by neighborhood. Tie-break on address for stable order when
  // multiple rows share a zip.
  const sortCol =
    sort === 'name' ? schema.buildings.name :
    sort === 'address' ? schema.buildings.zipCode :
    sort === 'segment' ? schema.buildings.segment :
    sort === 'sqft' ? schema.buildings.sqft :
    schema.buildings.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const buildingRows = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      address: schema.buildings.address,
      sqft: schema.buildings.sqft,
      numRooms: schema.buildings.numRooms,
      segment: schema.buildings.segment,
      customerId: schema.buildings.customerId,
    })
    .from(schema.buildings)
    .where(and(...filters))
    .orderBy(order, asc(schema.buildings.address));

  // Area counts per building (single query).
  const areaCounts = new Map<string, number>();
  if (buildingRows.length > 0) {
    const counts = await db
      .select({
        buildingId: schema.areas.buildingId,
        n: sql<number>`COUNT(*)`.as('n'),
      })
      .from(schema.areas)
      .groupBy(schema.areas.buildingId);
    for (const c2 of counts) {
      if (c2.buildingId) areaCounts.set(c2.buildingId, Number(c2.n));
    }
  }

  const customerNameById = new Map(customers.map((c2) => [c2.id, c2.name]));

  const showCreate = c.req.query('new') === '1';

  const customerOptions = customers.length === 0
    ? '<option value="">— no customers yet —</option>'
    : '<option value="">— none —</option>' + customers.map((c2) => `<option value="${escape(c2.id)}">${escape(c2.name)}</option>`).join('');

  const createForm = showCreate
    ? `<form class="card" id="building-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Name *</label>
            <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower B — 1500 Broadway" />
          </div>
          <div class="field">
            <label>Address</label>
            <input type="text" name="address" maxlength="500" />
          </div>
          <div class="field">
            <label>Customer</label>
            <select name="customerId">${customerOptions}</select>
          </div>
          <div class="field">
            <label>Segment</label>
            <select name="segment">
              <option value="commercial" selected>Commercial</option>
              <option value="residential">Residential</option>
            </select>
          </div>
          <div class="field">
            <label>Total sqft</label>
            <input type="number" name="sqft" min="0" step="1" placeholder="e.g. 25000" />
          </div>
          <div class="field">
            <label># rooms</label>
            <input type="number" name="numRooms" min="0" step="1" placeholder="e.g. 47" />
          </div>
        </div>
        <div class="field">
          <label>Notes</label>
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes"></textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Create building</button>
          <a class="btn btn-ghost" href="/app/buildings">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>`
    : '';

  // The list lives in a card with the search bar at the top so the
  // filter feels like a property of the table, not a separate section.
  // Same pattern as /app/team.
  const tableBody = buildingRows.length === 0
    ? `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All buildings <span class="muted">(0)</span></h2>
          ${searchForm(qs, '/app/buildings', { placeholder: 'Search name, address, notes…' })}
        </div>
        <div class="table-empty">
          <h2 style="margin:0 0 8px;font-size:20px;">No buildings yet</h2>
          <p style="margin:0 0 20px;">A building is a job site — an address with rooms you can bid on.</p>
        </div>
      </div>`
    : `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All buildings <span class="muted">(${buildingRows.length})</span></h2>
          ${searchForm(qs, '/app/buildings', { placeholder: 'Search name, address, notes…' })}
        </div>
        <table class="table">
        <thead>
          <tr>
            ${sortTh('name', 'Name', sort, dir, qs, ['sqft', 'created'] as const, 'left', '/app/buildings')}
            ${sortTh('address', 'Address', sort, dir, qs, ['sqft', 'created'] as const, 'left', '/app/buildings')}
            <th>Customer</th>
            ${sortTh('segment', 'Segment', sort, dir, qs, ['sqft', 'created'] as const, 'left', '/app/buildings')}
            ${sortTh('sqft', 'Sqft', sort, dir, qs, ['sqft', 'created'] as const, 'right', '/app/buildings')}
            <th style="text-align:right;"># Areas</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${buildingRows.map((b) => `
            <tr data-building-id="${escape(b.id)}">
              <td>${escape(b.name)}</td>
              <td>${b.address ? escape(b.address) : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td>${b.customerId ? escape(customerNameById.get(b.customerId) ?? '—') : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td><span class="badge ${b.segment === 'commercial' ? 'badge-sent' : 'badge-viewed'}">${b.segment}</span></td>
              <td class="mono" style="text-align:right;">${b.sqft ? b.sqft.toLocaleString('en-US') : '—'}</td>
              <td class="mono" style="text-align:right;">${areaCounts.get(b.id) ?? 0}</td>
              <td>
                <a class="btn btn-sm" href="/app/bids/new?buildingId=${encodeURIComponent(b.id)}">+ Bid</a>
                <button class="btn btn-sm btn-danger" data-action="delete">Delete</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      </div>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${buildingRows.length} ${buildingRows.length === 1 ? 'building' : 'buildings'}</span>
          <h1>Buildings</h1>
          <p class="page-sub">Job sites with rooms, sqft, surfaces. Use them in bids.</p>
        </div>
        <a class="btn btn-primary" href="/app/buildings?new=1">+ New building</a>
      </div>

      ${createForm}
      ${tableBody}
    </div>

    <script>
      (function () {
        var form = document.getElementById('building-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
            // Number inputs must be parsed as numbers, not strings --
            // the server validates that r.sqft is typeof number and
            // rejects the string '25000' with "sqft must be a
            // non-negative integer" even though 25000 is a valid
            // number. Empty number inputs are dropped (the server
            // treats undefined as leave-the-column-null).
            var body = {};
            form.querySelectorAll('input, textarea, select').forEach(function (i) {
              if (!i.name) return;
              if (i.type === 'number') {
                if (i.value === '' || i.value === null || i.value === undefined) return;
                var n = Number(i.value);
                if (!Number.isFinite(n)) return;
                body[i.name] = Math.trunc(n);
              } else {
                body[i.name] = i.value;
              }
            });
            try {
              var res = await fetch('/api/buildings', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Building created', 'success');
                setTimeout(function () { window.location.href = '/app/buildings'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create building';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create building';
            }
          });
        }

        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('tr');
          var id = row && row.getAttribute('data-building-id');
          if (!id) return;
          if (!confirm('Delete this building?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/buildings/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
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
      title: 'Buildings · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Buildings' })),
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBuildings;
