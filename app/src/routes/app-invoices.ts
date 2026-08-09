/**
 * /app/invoices — Invoice list (cream cards).
 *
 * Server-rendered HTML. List of invoices with status filter pills.
 * The "+ New invoice" button shows an inline create form (customer
 * dropdown from the org's customers, line items added with JS).
 *
 * v0.9: redesigned from a sortable table to cream cards to match the
 * dashboard. Sort moved to a dropdown in the filter bar. The aging
 * summary banner (overdue amounts by age bucket) stays above the
 * card list — it's a high-signal summary that operators check daily.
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
import { readListParams, searchForm, buildHref, type SortDir } from '../lib/list';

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

type SortField = 'number' | 'customer' | 'status' | 'total' | 'due' | 'age' | 'created';
const SORT_FIELDS = ['number', 'customer', 'status', 'total', 'due', 'age', 'created'] as const;
const DEFAULT_SORT: readonly [SortField, SortDir] = ['created', 'desc'];
const BASE = '/app/invoices';

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatAbsoluteDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function sortDropdown(qs: URLSearchParams, base: string): string {
  const status = qs.get('status');
  const q = qs.get('q');
  const current = `${qs.get('sort') ?? 'created'}-${qs.get('dir') ?? 'desc'}`;
  const options = [
    { value: 'created-desc', label: 'Newest first' },
    { value: 'created-asc', label: 'Oldest first' },
    { value: 'due-asc', label: 'Due soonest' },
    { value: 'due-desc', label: 'Due latest' },
    { value: 'age-desc', label: 'Most overdue' },
    { value: 'total-desc', label: 'Highest total' },
    { value: 'total-asc', label: 'Lowest total' },
    { value: 'number-asc', label: 'Invoice # A–Z' },
  ];
  const hidden: string[] = [];
  if (status) hidden.push(`<input type="hidden" name="status" value="${escape(status)}" />`);
  if (q) hidden.push(`<input type="hidden" name="q" value="${escape(q)}" />`);
  return `<form class="sort-form" method="get" action="${base}">
    ${hidden.join('\n    ')}
    <label class="sort-label">Sort</label>
    <select name="sort-pair" onchange="this.form.submit()" aria-label="Sort order">
      ${options.map((o) => `<option value="${o.value}"${o.value === current ? ' selected' : ''}>${o.label}</option>`).join('')}
    </select>
    <input type="hidden" name="sort" value="" id="sort-pair-sort" />
    <input type="hidden" name="dir" value="" id="sort-pair-dir" />
  </form>
  <script>
    (function () {
      var form = document.querySelector('form.sort-form');
      if (!form) return;
      function split() {
        var pair = form.querySelector('select[name="sort-pair"]').value;
        var parts = pair.split('-');
        form.querySelector('#sort-pair-sort').value = parts[0] || 'created';
        form.querySelector('#sort-pair-dir').value = parts[1] || 'desc';
      }
      form.addEventListener('submit', split);
      form.querySelector('select[name="sort-pair"]').addEventListener('change', split);
    })();
  </script>`;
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
  const { q, sort, dir } = readListParams(qs, SORT_FIELDS, DEFAULT_SORT);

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

  // Customer names for the cards.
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
    `<a href="${buildHref(BASE, qs, { status: null })}"${validStatus === null ? ' class="active"' : ''}>All</a>`,
    ...INVOICE_STATUSES.map(
      (s) => `<a href="${buildHref(BASE, qs, { status: s })}"${validStatus === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  const createForm = showCreate
    ? `<form class="cream-card-sm" id="invoice-create-form" style="margin-top:24px;">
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

  const cardBody = rows.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All invoices <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search invoice # or customer…' })}
        </div>
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${validStatus ? `No ${validStatus} invoices.` : 'No invoices yet'}</h2>
        <p style="margin:0 0 20px;">${validStatus ? 'Try a different status or create a new invoice.' : 'Create one from a won bid, or build it manually.'}</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All invoices <span class="muted">(${rows.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search invoice # or customer…' })}
        </div>
      </div>
      <ul class="invoice-list" aria-label="Invoices">
          ${rows.map((inv) => {
            const customerName = customerNameById[inv.customerId] ?? '—';
            const dpd = daysPastDue(inv.dueDate, new Date());
            const ageLine = (() => {
              if (dpd === null) return `<span style="color:rgba(0,0,0,0.5);">No due date</span>`;
              if (dpd <= 0) return `<span style="color:rgba(0,0,0,0.55);">${dpd === 0 ? 'due today' : `due in ${-dpd}d`} · ${escape(formatAbsoluteDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate))}</span>`;
              const bucket = agingBucket(dpd);
              const cls = bucket === '1-30' ? 'invoice-card-age-warn' : 'invoice-card-age-bad';
              return `<span class="${cls}">${dpd}d late · ${escape(formatAbsoluteDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate))}</span>`;
            })();
            return `<li><a class="invoice-card" href="/app/invoices/${escape(inv.id)}" aria-label="Open invoice ${escape(inv.invoiceNumber)}">
              <div class="invoice-card-info">
                <div class="invoice-card-number">${escape(inv.invoiceNumber)}</div>
                <div class="invoice-card-customer">${escape(customerName)}</div>
              </div>
              <span class="invoice-card-status invoice-card-status-${escape(inv.status)}">${escape(inv.status)}</span>
              <div>
                <div class="invoice-card-money">${formatCentsServer(inv.totalCents)}</div>
                <div class="invoice-card-age">${ageLine}</div>
              </div>
            </a>${inv.status === 'draft' ? `<div style="margin:-4px 22px 12px;display:flex;justify-content:flex-end;"><button class="building-card-action building-card-action-danger" data-action="delete" data-invoice-id="${escape(inv.id)}">Delete</button></div>` : ''}</li>`;
          }).join('')}
        </ul>`;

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

      ${createForm}
      ${cardBody}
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
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appInvoices;
