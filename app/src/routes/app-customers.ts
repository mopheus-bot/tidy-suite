/**
 * /app/customers — Customer list + create (inline).
 *
 * Server-rendered HTML. List of customers with name, address, contact. The
 * "New customer" button shows an inline create form.
 *
 * v0.5: list + create only. Edit comes later. Per-row actions: view (no detail
 * page yet), delete.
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

const appCustomers = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appCustomers.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appCustomers.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const { q, sort, dir } = readListParams(qs, ['name', 'address', 'contact', 'email', 'phone', 'created'] as const, ['name', 'asc'] as const);

  // Search across every visible text column — name, address, contact
  // name/email/phone, notes. The search input lives in the same card as
  // the table, and operators expect the box to match anything they can
  // see in the row, not just the leftmost column.
  const filters = [eq(schema.customers.orgId, orgId)];
  if (q) {
    filters.push(
      or(
        like(schema.customers.name, `%${q}%`),
        like(schema.customers.address, `%${q}%`),
        like(schema.customers.contactName, `%${q}%`),
        like(schema.customers.contactEmail, `%${q}%`),
        like(schema.customers.contactPhone, `%${q}%`),
        like(schema.customers.notes, `%${q}%`),
      )!
    );
  }

  // Address sort uses the normalized zip_code column (extracted on
  // write via src/lib/zip.ts) so rows cluster by neighborhood instead
  // of by full-address string. Tie-break on address for stable order
  // when multiple rows share a zip.
  const sortCol =
    sort === 'name' ? schema.customers.name :
    sort === 'address' ? schema.customers.zipCode :
    sort === 'contact' ? schema.customers.contactName :
    sort === 'email' ? schema.customers.contactEmail :
    sort === 'phone' ? schema.customers.contactPhone :
    schema.customers.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const customers = await db
    .select()
    .from(schema.customers)
    .where(and(...filters))
    .orderBy(order, asc(schema.customers.address));

  const showCreate = c.req.query('new') === '1';

  const createForm = showCreate
    ? `<form class="card" id="customer-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Name *</label>
            <input type="text" name="name" required maxlength="200" placeholder="e.g. Tower Office Group" />
          </div>
          <div class="field">
            <label>Address</label>
            <input type="text" name="address" maxlength="500" placeholder="1500 Broadway, NYC" />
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
          <textarea name="notes" rows="3" maxlength="2000" placeholder="Internal notes (e.g. contract start, key contacts)"></textarea>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Create customer</button>
          <a class="btn btn-ghost" href="/app/customers">Cancel</a>
          <span class="field-hint" data-status></span>
        </div>
      </form>`
    : '';

  // The list lives in a card with the search bar at the top so the
  // filter feels like a property of the table, not a separate section.
  // Same pattern as /app/team.
  const tableBody = customers.length === 0
    ? `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(0)</span></h2>
          ${searchForm(qs, '/app/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
        <div class="table-empty">
          <h2 style="margin:0 0 8px;font-size:20px;">No customers yet</h2>
          <p style="margin:0 0 20px;">Add a customer to start tracking them.</p>
        </div>
      </div>`
    : `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All customers <span class="muted">(${customers.length})</span></h2>
          ${searchForm(qs, '/app/customers', { placeholder: 'Search name, address, contact, email…' })}
        </div>
        <table class="table">
        <thead>
          <tr>
            ${sortTh('name', 'Name', sort, dir, qs, ['created'] as const, 'left', '/app/customers')}
            ${sortTh('address', 'Address', sort, dir, qs, ['created'] as const, 'left', '/app/customers')}
            ${sortTh('contact', 'Contact', sort, dir, qs, ['created'] as const, 'left', '/app/customers')}
            ${sortTh('email', 'Email', sort, dir, qs, ['created'] as const, 'left', '/app/customers')}
            ${sortTh('phone', 'Phone', sort, dir, qs, ['created'] as const, 'left', '/app/customers')}
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${customers.map((c2) => `
            <tr data-customer-id="${escape(c2.id)}">
              <td>${escape(c2.name)}</td>
              <td>${c2.address ? escape(c2.address) : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td>${c2.contactName ? escape(c2.contactName) : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td>${c2.contactEmail ? `<a href="mailto:${escape(c2.contactEmail)}">${escape(c2.contactEmail)}</a>` : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td>${c2.contactPhone ? escape(c2.contactPhone) : '<span style="color:var(--paper-3)">—</span>'}</td>
              <td><button class="btn btn-sm btn-danger" data-action="delete">Delete</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      </div>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${customers.length} ${customers.length === 1 ? 'customer' : 'customers'}</span>
          <h1>Customers</h1>
          <p class="page-sub">Won bids become customers. Track contacts, notes, buildings.</p>
        </div>
        <a class="btn btn-primary" href="/app/customers?new=1">+ New customer</a>
      </div>

      ${createForm}
      ${tableBody}
    </div>

    <script>
      (function () {
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        var form = document.getElementById('customer-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            var status = form.querySelector('[data-status]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
            var body = {};
            form.querySelectorAll('input, textarea').forEach(function (i) {
              if (i.name) body[i.name] = i.value;
            });
            try {
              var res = await fetch('/api/customers', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Customer created', 'success');
                setTimeout(function () { window.location.href = '/app/customers'; }, 400);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create customer';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create customer';
            }
          });
        }

        document.addEventListener('click', async function (e) {
          var btn = e.target.closest('[data-action="delete"]');
          if (!btn) return;
          var row = btn.closest('tr');
          var id = row && row.getAttribute('data-customer-id');
          if (!id) return;
          if (!confirm('Delete this customer?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/customers/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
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
      title: 'Customers · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Customers' })),
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appCustomers;
