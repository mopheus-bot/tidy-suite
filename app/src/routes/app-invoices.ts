/**
 * /app/invoices — Invoice list + create (inline).
 *
 * Server-rendered HTML. List of invoices with status filter pills.
 * The "+ New invoice" button shows an inline create form (customer dropdown
 * from the org's customers, line items added with JS).
 *
 * v0.8 (week 9): first cut. Per-row actions: view (detail page), delete
 * (drafts only). PDF download + send/mark-paid live on the detail page.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, type SQL, inArray } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { buildAgingReport, daysPastDue, agingBucket } from '../lib/late-invoices';
import { readListParams, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';

const appInvoices = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appInvoices.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'overdue', 'void'] as const;
type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function statusBadge(status: InvoiceStatus): string {
  return `<span class="badge badge-${status}">${status}</span>`;
}

appInvoices.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const status = qs.get('status');
  const validStatus = status && (INVOICE_STATUSES as readonly string[]).includes(status)
    ? (status as InvoiceStatus)
    : null;
  const { q, sort, dir } = readListParams(qs, ['number', 'customer', 'status', 'total', 'due', 'age', 'created'] as const, ['created', 'desc'] as const);

  const filters: SQL[] = [eq(schema.invoices.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.invoices.status, validStatus));
  if (q) {
    // Search across invoice number AND customer name. Customers are
    // matched by name and we OR the resulting customerIds into the
    // invoice filter. Cheap because customer count per org is small
    // and we scope to the active org.
    const matchingCustomerIds = await db
      .select({ id: schema.customers.id })
      .from(schema.customers)
      .where(and(
        eq(schema.customers.orgId, orgId),
        like(schema.customers.name, `%${q}%`),
      ));
    const custIds = matchingCustomerIds.map((c) => c.id);
    if (custIds.length > 0) {
      filters.push(
        or(
          like(schema.invoices.invoiceNumber, `%${q}%`),
          inArray(schema.invoices.customerId, custIds),
        )!
      );
    } else {
      filters.push(like(schema.invoices.invoiceNumber, `%${q}%`));
    }
  }

  const sortCol =
    sort === 'number' ? schema.invoices.invoiceNumber :
    sort === 'customer' ? schema.invoices.customerId :
    sort === 'status' ? schema.invoices.status :
    sort === 'total' ? schema.invoices.totalCents :
    sort === 'due' ? schema.invoices.dueDate :
    sort === 'age' ? schema.invoices.dueDate :  // age sort = due date sort
    schema.invoices.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const rows = await db
    .select()
    .from(schema.invoices)
    .where(and(...filters))
    .orderBy(order)
    .limit(200);

  // Aging report — runs over ALL of the org's sent/overdue invoices,
  // not just the filtered subset. The summary banner stays accurate
  // even when the operator is filtering by status=paid.
  const agingInputRows = await db
    .select({
      dueDate: schema.invoices.dueDate,
      totalCents: schema.invoices.totalCents,
      status: schema.invoices.status,
    })
    .from(schema.invoices)
    .where(eq(schema.invoices.orgId, orgId));
  const aging = buildAgingReport(agingInputRows, new Date());

  // Customer names for the table.
  const customerIds = Array.from(new Set(rows.map((r) => r.customerId).filter((id): id is string => Boolean(id))));
  let customerNameById: Record<string, string> = {};
  if (customerIds.length > 0) {
    const customerRows = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId));
    customerNameById = Object.fromEntries(customerRows.map((c2) => [c2.id, c2.name]));
  }

  const showCreate = c.req.query('new') === '1';
  let customerOptions = '';
  if (showCreate) {
    const allCustomers = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId))
      .orderBy(asc(schema.customers.name));
    customerOptions = allCustomers.length === 0
      ? `<option value="" disabled>No customers yet — create one first</option>`
      : allCustomers.map((c2) => `<option value="${escape(c2.id)}">${escape(c2.name)}</option>`).join('');
  }

  const filterLinks = [
    `<a href="${buildHref('/app/invoices', qs, { status: null })}"${validStatus === null ? ' class="active"' : ''}>All</a>`,
    ...INVOICE_STATUSES.map(
      (s) => `<a href="${buildHref('/app/invoices', qs, { status: s })}"${validStatus === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  const createForm = showCreate
    ? `<form class="card" id="invoice-create-form" style="margin-top:24px;">
        <div class="profile-grid">
          <div class="field">
            <label>Customer *</label>
            <select name="customerId" required>
              <option value="">Pick a customer</option>
              ${customerOptions}
            </select>
          </div>
          <div class="field">
            <label>Due date (optional)</label>
            <input type="date" name="dueDate" />
          </div>
          <div class="field">
            <label>Tax (cents, optional)</label>
            <input type="number" name="taxCents" min="0" step="1" value="0" />
            <span class="field-hint">0 = no tax for now. Set per line item if needed.</span>
          </div>
        </div>
        <div class="field">
          <label>Notes (optional, shown on the PDF)</label>
          <textarea name="notes" rows="2" maxlength="2000" placeholder="e.g. Net 30 · Thanks for the Q3 work"></textarea>
        </div>
        <div class="field">
          <label>Line items *</label>
          <div id="line-items" class="areas-editor"></div>
          <button type="button" class="add-row" id="add-line">+ Add line item</button>
        </div>
        <div style="margin-top:16px;display:flex;gap:8px;align-items:center;">
          <button type="submit" class="btn btn-primary">Create draft invoice</button>
          <a class="btn btn-ghost" href="/app/invoices">Cancel</a>
        </div>
      </form>`
    : '';

  // The list lives in a card with status filter + search at the top
  // so the filters feel like properties of the table, not separate
  // sections. Same pattern as /app/team.
  const tableBody = rows.length === 0
    ? `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All invoices <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, '/app/invoices', { placeholder: 'Search invoice # or customer…' })}
        </div>
        <div class="table-empty">
          <h2 style="margin:0 0 8px;font-size:20px;">${validStatus ? `No ${validStatus} invoices.` : 'No invoices yet'}</h2>
          <p style="margin:0 0 20px;">${validStatus ? 'Try a different status or create a new invoice.' : 'Create one from a won bid, or build it manually.'}</p>
        </div>
      </div>`
    : `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All invoices <span class="muted">(${rows.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, '/app/invoices', { placeholder: 'Search invoice # or customer…' })}
        </div>
        <table class="table">
        <thead>
          <tr>
            ${sortTh('number', 'Invoice #', sort, dir, qs, ['total', 'created'] as const, 'left', '/app/invoices')}
            <th>Customer</th>
            ${sortTh('status', 'Status', sort, dir, qs, ['total', 'created'] as const, 'left', '/app/invoices')}
            ${sortTh('total', 'Total', sort, dir, qs, ['total', 'created'] as const, 'right', '/app/invoices')}
            ${sortTh('due', 'Due', sort, dir, qs, ['total', 'created'] as const, 'left', '/app/invoices')}
            ${sortTh('age', 'Age', sort, dir, qs, ['total', 'created'] as const, 'left', '/app/invoices')}
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((inv) => {
            const customerName = customerNameById[inv.customerId] ?? '—';
            const dpd = daysPastDue(inv.dueDate, new Date());
            const ageCell = (() => {
              if (dpd === null) return '<span class="muted">—</span>';
              if (dpd <= 0) return `<span class="muted">${dpd === 0 ? 'due today' : `in ${-dpd}d`}</span>`;
              const bucket = agingBucket(dpd);
              const cls = bucket === '1-30' ? 'age-warn' : 'age-bad';
              return `<span class="${cls}">${dpd}d late</span>`;
            })();
            return `
            <tr>
              <td><a href="/app/invoices/${escape(inv.id)}">${escape(inv.invoiceNumber)}</a></td>
              <td>${escape(customerName)}</td>
              <td>${statusBadge(inv.status as InvoiceStatus)}</td>
              <td class="mono">${formatCentsServer(inv.totalCents)}</td>
              <td>${formatDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate)}</td>
              <td>${ageCell}</td>
              <td style="text-align:right;">
                ${inv.status === 'draft' ? `<button class="btn btn-sm btn-danger" data-action="delete" data-invoice-id="${escape(inv.id)}">Delete</button>` : ''}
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
          <span class="eyebrow">${rows.length} ${rows.length === 1 ? 'invoice' : 'invoices'}</span>
          <h1>Invoices</h1>
          <p class="page-sub">Send branded invoices. Manual payments or Stripe checkout.</p>
        </div>
        <a class="btn btn-primary" href="/app/invoices?new=1">+ New invoice</a>
      </div>

      ${aging.totalOverdueCount > 0 ? `
      <div class="aging-summary">
        <div class="aging-head">
          <div>
            <span class="eyebrow">Aging</span>
            <h2 style="margin:4px 0 0;font-size:22px;">${formatCentsServer(aging.totalOverdueCents)} overdue</h2>
            <p class="page-sub" style="margin:4px 0 0;">${aging.totalOverdueCount} ${aging.totalOverdueCount === 1 ? 'invoice' : 'invoices'} past due · auto-reminders fire at 1, 7, 30, 60 days</p>
          </div>
        </div>
        <div class="aging-buckets">
          ${(['1-30', '31-60', '90+'] as const).map((b) => {
            const bucket = aging.buckets[b];
            const label = b === '1-30' ? '1–30 days' : b === '31-60' ? '31–60 days' : '90+ days';
            return `
              <a class="aging-bucket aging-bucket-${b === '1-30' ? 'early' : b === '31-60' ? 'mid' : 'late'}" href="/app/invoices?status=overdue">
                <div class="aging-bucket-label">${label}</div>
                <div class="aging-bucket-count">${bucket.count}</div>
                <div class="aging-bucket-total">${formatCentsServer(bucket.totalCents)}</div>
              </a>
            `;
          }).join('')}
        </div>
      </div>
      ` : ''}

      <div style="display:flex;gap:8px;margin-bottom:20px;font-size:13px;flex-wrap:wrap;">
        <span class="eyebrow" style="margin-right:4px;">Filter</span>
        ${filterLinks}
      </div>

      ${createForm}
      ${tableBody}
    </div>

    <script>
      (function () {
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        // Line items editor (add/remove rows).
        var lineItemsContainer = document.getElementById('line-items');
        var addLineBtn = document.getElementById('add-line');
        if (lineItemsContainer && addLineBtn) {
          function addLineRow() {
            var row = document.createElement('div');
            row.className = 'area-row';
            row.innerHTML =
              '<input type="text" name="li_description" placeholder="Description" />' +
              '<input type="number" name="li_qty" min="0.01" step="0.01" value="1" />' +
              '<input type="number" name="li_rate" min="0" step="1" placeholder="Rate (cents)" />' +
              '<button type="button" class="btn-remove" title="Remove line">×</button>';
            row.querySelector('.btn-remove').addEventListener('click', function () { row.remove(); });
            lineItemsContainer.appendChild(row);
          }
          addLineBtn.addEventListener('click', addLineRow);
          // Start with one empty row.
          addLineRow();
        }

        var form = document.getElementById('invoice-create-form');
        if (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var submitBtn = form.querySelector('button[type="submit"]');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
            // Collect line items.
            var lineItems = [];
            var rowErr = null;
            form.querySelectorAll('.area-row').forEach(function (row) {
              var desc = row.querySelector('[name="li_description"]').value.trim();
              var qty = parseFloat(row.querySelector('[name="li_qty"]').value);
              var rate = parseInt(row.querySelector('[name="li_rate"]').value, 10);
              if (!desc) { rowErr = 'Every line item needs a description.'; return; }
              if (isNaN(qty) || qty < 0) { rowErr = 'Qty must be a positive number.'; return; }
              if (isNaN(rate) || rate < 0) { rowErr = 'Rate must be a non-negative integer (cents).'; return; }
              lineItems.push({
                description: desc,
                qtyX100: Math.round(qty * 100),
                rateCents: rate,
                totalCents: Math.round(qty * rate),
              });
            });
            if (rowErr) { tidyToast(rowErr, 'error'); submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; return; }
            if (lineItems.length === 0) { tidyToast('Add at least one line item.', 'error'); submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; return; }
            var body = {
              customerId: form.querySelector('[name="customerId"]').value,
              lineItems: lineItems,
            };
            var dueDate = form.querySelector('[name="dueDate"]').value;
            if (dueDate) body.dueDate = new Date(dueDate).getTime();
            var taxCents = parseInt(form.querySelector('[name="taxCents"]').value, 10);
            if (!isNaN(taxCents) && taxCents > 0) body.taxCents = taxCents;
            var notes = form.querySelector('[name="notes"]').value.trim();
            if (notes) body.notes = notes;
            try {
              var res = await fetch('/api/invoices', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body)
              });
              var data = await res.json();
              if (res.ok) {
                tidyToast('Invoice created', 'success');
                setTimeout(function () { window.location.href = '/app/invoices/' + data.invoice.id; }, 500);
              } else {
                tidyToast(data.message || data.error || 'Failed', 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = 'Create draft invoice';
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create draft invoice';
            }
          });
        }

        // Delete (drafts only).
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="delete"][data-invoice-id]');
          if (!btn) return;
          var id = btn.getAttribute('data-invoice-id');
          if (!id) return;
          if (!confirm('Delete this draft invoice?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/invoices/' + id, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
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
      title: 'Invoices · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Invoices' })),
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appInvoices;
