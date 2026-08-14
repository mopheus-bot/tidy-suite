/**
 * /app/customers/invoices — V3 Customers > Invoices.
 *
 * Per IA-V3.md §3.2 + §9.5 PR-D (2026-08-14): the V2 invoice list
 * at `/app/outbound/invoices` moves to the V3 path
 * `/app/customers/invoices`. The popup pattern is unchanged (the
 * V2 list was already V3-shaped: `?invoice=:id` for detail,
 * `?new=1` for create, the same inline-edit + action-handler
 * infrastructure). The V2 detail page (`/app/outbound/invoices/:id`)
 * is killed — the popup is the only detail path.
 *
 * What changes:
 *   - Mount path: `/app/outbound/invoices` → `/app/customers/invoices`
 *   - Customers parent tab is lit in the topnav (not Outbound, which
 *     doesn't exist in V3 — per IA-V3 §3 the Outbound tab was demoted
 *     into Customers > Comms + Customers > Contracts)
 *   - Internal links: customer-popup link in the invoice popup now
 *     points to `/app/customers/list?customer=:id` (V3, will 404
 *     until the V3 customers list ships — see follow-up note in
 *     §14.5)
 *   - Aging bucket filter: `/app/customers/invoices?status=overdue`
 *     (was `/app/outbound/invoices?status=overdue`)
 *
 * What stays:
 *   - Popup pattern (entity-popup infra, V3-shaped already)
 *   - Aging report (`lib/late-invoices.buildAgingReport`)
 *   - Status filter pills, sort dropdown, search
 *   - Card layout (cream cards, v0.9 design)
 *   - V2 detail behavior is gone — the popup covers all use cases
 *     that the V2 detail page served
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
import { readListParams, searchForm, buildHref, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';
import {
  renderEntityPopup,
  renderEntityFieldRow,
  renderEntityNameField,
  entityPopupScript,
} from '../lib/entity-popup';

const appCustomersInvoices = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// escapeAttr is used for embedding free-form strings into data-attrs
// (data-entity-customerName, etc.). The shared `escape` HTML-escapes
// only — for attribute values we need the extra `"` <-> `&quot;`
// mapping to prevent breaking out of the attribute.
function escapeAttr(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
appCustomersInvoices.use('/', async (c, next) => {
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
const BASE = '/app/customers/invoices';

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

const INVOICE_SORT_OPTIONS = [
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'due-asc', label: 'Due soonest' },
  { value: 'due-desc', label: 'Due latest' },
  { value: 'age-desc', label: 'Most overdue' },
  { value: 'total-desc', label: 'Highest total' },
  { value: 'total-asc', label: 'Lowest total' },
  { value: 'number-asc', label: 'Invoice # A–Z' },
] as const;
const INVOICE_SORT_DEFAULT = 'created-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, INVOICE_SORT_OPTIONS, INVOICE_SORT_DEFAULT);
}

appCustomersInvoices.get('/', async (c) => {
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

  // All customers for the "+ New invoice" customer dropdown in the
  // create popup. Computed unconditionally (the create popup needs
  // the options regardless of the ?new=1 query).
  const allCustomers = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(asc(schema.customers.name));
  const customerOptions = allCustomers.length === 0
    ? `<option value="" disabled>No customers yet — create one first</option>`
    : allCustomers.map((c2) => `<option value="${escape(c2.id)}">${escape(c2.name)}</option>`).join('');

  const filterLinks = [
    `<a href="${buildHref(BASE, qs, { status: null })}"${validStatus === null ? ' class="active"' : ''}>All</a>`,
    ...INVOICE_STATUSES.map(
      (s) => `<a href="${buildHref(BASE, qs, { status: s })}"${validStatus === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  const filterBar = `<div class="filter-bar">
        <h2 style="margin:0;font-size:18px;">All invoices <span class="muted">(${rows.length})</span></h2>
        <div class="filter-group">
          <span class="eyebrow">Filter</span>
          ${filterLinks}
        </div>
        ${sortDropdown(qs, BASE)}
        ${searchForm(qs, BASE, { placeholder: 'Search invoice # or customer…' })}
      </div>`;
  const cardBody = rows.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${validStatus ? `No ${validStatus} invoices.` : 'No invoices yet'}</h2>
        <p style="margin:0 0 20px;">${validStatus ? 'Try a different status or create a new invoice.' : 'Create one from a won bid, or build it manually.'}</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        ${filterBar}
        <ul class="invoice-list" aria-label="Invoices">
          ${rows.map((inv) => {
            const customerName = customerNameById[inv.customerId] ?? '—';
            const dpd = daysPastDue(inv.dueDate, new Date());
            const issuedAt = inv.createdAt instanceof Date ? inv.createdAt.getTime() : (typeof inv.createdAt === 'number' ? inv.createdAt : (inv.createdAt ? new Date(inv.createdAt as string).getTime() : 0));
            const dueAt = inv.dueDate instanceof Date ? inv.dueDate.getTime() : (typeof inv.dueDate === 'number' ? inv.dueDate : (inv.dueDate ? new Date(inv.dueDate as string).getTime() : 0));
            const ageLine = (() => {
              if (dpd === null) return `<span style="color:rgba(0,0,0,0.5);">No due date</span>`;
              if (dpd <= 0) return `<span style="color:rgba(0,0,0,0.55);">${dpd === 0 ? 'due today' : `due in ${-dpd}d`} · ${escape(formatAbsoluteDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate))}</span>`;
              const bucket = agingBucket(dpd);
              const cls = bucket === '1-30' ? 'invoice-card-age-warn' : 'invoice-card-age-bad';
              return `<span class="${cls}">${dpd}d late · ${escape(formatAbsoluteDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate))}</span>`;
            })();
            return `<li><a class="invoice-card" data-entity-card="invoice" data-entity-id="${escape(inv.id)}"
                  data-entity-number="${escapeAttr(inv.invoiceNumber)}"
                  data-entity-customerId="${escape(inv.customerId ?? '')}"
                  data-entity-customerName="${escapeAttr(customerName)}"
                  data-entity-status="${escapeAttr(inv.status)}"
                  data-entity-totalCents="${inv.totalCents}"
                  data-entity-subtotalCents="${inv.subtotalCents}"
                  data-entity-taxCents="${inv.taxCents}"
                  data-entity-issuedAt="${issuedAt}"
                  data-entity-dueAt="${dueAt}"
                  data-entity-dpd="${dpd === null ? '' : dpd}"
                  data-entity-hasPdf="${inv.pdfR2Key ? '1' : '0'}"
                  data-entity-notes="${escapeAttr(inv.notes ?? '')}"
                  href="/app/customers/invoices?invoice=${escape(inv.id)}" aria-label="Open invoice ${escape(inv.invoiceNumber)}">
              <div class="invoice-card-info">
                <div class="invoice-card-number">${escape(inv.invoiceNumber)}</div>
                <div class="invoice-card-customer">${escape(customerName)}</div>
              </div>
              <span class="invoice-card-status invoice-card-status-${escape(inv.status)}">${escape(inv.status)}</span>
              <div>
                <div class="invoice-card-money">${formatCentsServer(inv.totalCents)}</div>
                <div class="invoice-card-age">${ageLine}</div>
              </div>
            </a></li>`;
          }).join('')}
        </ul>
      </div>`;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Customers</span>
          <h1 style="margin-top:8px;">Invoices</h1>
          <p class="page-sub">${rows.length === 0 ? 'Send branded invoices. Manual payments or Stripe checkout.' : `${rows.length} ${rows.length === 1 ? 'invoice' : 'invoices'} · aging + status at a glance.`}</p>
        </div>
        <a class="btn btn-primary" href="/app/customers/invoices?new=1" data-entity-new="invoice">+ New invoice</a>
      </div>

      <div class="cream-section" style="margin-top:24px;">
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
              <a class="aging-bucket aging-bucket-${b === '1-30' ? 'early' : b === '31-60' ? 'mid' : 'late'}" href="/app/customers/invoices?status=overdue">
                <div class="aging-bucket-label">${label}</div>
                <div class="aging-bucket-count">${bucket.count}</div>
                <div class="aging-bucket-total">${formatCentsServer(bucket.totalCents)}</div>
              </a>
            `;
          }).join('')}
        </div>
      </div>
      ` : ''}

      ${cardBody}
      </div>
    </div>

    ${renderEntityPopup({
      entityName: 'invoice',
      queryParam: 'invoice',
      apiPrefix: '/api/invoices',
      supportsCreate: true,
      renderBody: ({ mode }) => {
        if (mode === 'create') {
          return `
            <form class="entity-popup-create-form" id="invoice-create-form" data-entity-popup-form>
              <h2 class="entity-popup-create-title">New invoice</h2>
              <p class="muted" style="margin:0 0 16px;font-size:13px;">Create a draft invoice. Add line items below; the customer sees them on the PDF.</p>
              <div class="form-grid">
                <div class="form-row" data-form-field="customerId">
                  <span class="form-label">Customer *</span>
                  <div data-form-mode="view" hidden></div>
                  <div data-form-mode="create">
                    <select class="form-select" name="customerId" required autocomplete="off">
                      <option value="">Pick a customer</option>
                      ${customerOptions}
                    </select>
                  </div>
                </div>
                ${renderEntityFieldRow({ field: 'dueDate', label: 'Due date (optional)', inputType: 'date' })}
                ${renderEntityFieldRow({
                  field: 'taxCents',
                  label: 'Tax (¢, optional)',
                  inputType: 'text',
                  inputMode: 'numeric',
                  value: '0',
                  maxLength: 9,
                  valueClass: 'mono',
                })}
              </div>
              <div class="form-section">
                ${renderEntityFieldRow({ field: 'notes', label: 'Notes (optional, shown on the PDF)', inputType: 'textarea', defaultValue: '', maxLength: 2000, placeholder: 'e.g. Net 30 · Thanks for the Q3 work' })}
              </div>
              <div class="form-section">
                <div class="form-section-label">Line items *</div>
                <div class="form-section-hint">At least one line item required. Add a description, quantity, and rate (in cents).</div>
                <div id="line-items" class="areas-editor"></div>
                <button type="button" class="add-row" id="add-line">+ Add line item</button>
              </div>
              <div class="form-footer">
                <div class="form-footer-right">
                  <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                  <button type="submit" class="btn btn-cta">Create draft invoice</button>
                </div>
              </div>
            </form>
          `;
        }
        // View mode: invoice summary. The shared infra copies the
        // card's data-entity-* values into the data-entity-field
        // v0.12.24 (2026-08-13) — migrated the view-mode body to the
        // form-parity structure that the profile / customer /
        // prospect / bid popups use. The previous hand-rolled
        // form-row structure (form-value as a direct child of
        // form-row, no data-form-mode wrapper, kebab-case
        // data-popup attrs) is gone. Now uses renderEntityNameField
        // for the invoice number pill (purple, same as every other
        // popup title) and renderEntityFieldRow for every field.
        // The Status pill keeps its per-state invoice-card-status
        // pill but now lives inside a form-value wrapper so the
        // pill sits at the right edge of the row with the same
        // visual weight as the other rows. The Customer row uses
        // the new `as: 'a'` helper option to render the form-value
        // as a clickable link to the customer detail page. The
        // page-side JS was updated to find elements by the new
        // camelCase data-popup attrs (matching the field names).
        // Operators edit via the detail page; the popup is a
        // summary, not an edit form. A capture-phase click handler
        // in the page script stops the shared infra's click-to-
        // edit from activating on the data-entity-field elements.
        return `
          ${renderEntityNameField({ value: '' })}
          <div class="form-grid">
            ${renderEntityFieldRow({ field: 'customerName', label: 'Customer', value: '', as: 'a' })}
            <div class="form-row" data-form-field="status">
              <span class="form-label">Status</span>
              <div data-form-mode="view">
                <span class="form-value" data-popup="status-pill">
                  <span class="invoice-card-status" data-entity-field="status"></span>
                </span>
              </div>
            </div>
            ${renderEntityFieldRow({ field: 'totalCents', label: 'Total', value: '', valueClass: 'mono' })}
            ${renderEntityFieldRow({ field: 'issuedAt', label: 'Issued', value: '' })}
            ${renderEntityFieldRow({ field: 'dueAt', label: 'Due', value: '' })}
            ${renderEntityFieldRow({ field: 'notes', label: 'Notes', value: '' })}
          </div>
        `;
      },
      renderActions: () => `
        <div class="entity-popup-actions-row">
          <button type="button" class="btn btn-primary" data-action="popup-send" hidden>Send</button>
          <button type="button" class="btn" data-action="popup-mark-paid" hidden>Mark as paid</button>
          <button type="button" class="btn" data-action="popup-record-payment" hidden>Record payment</button>
          <button type="button" class="btn" data-action="popup-void" hidden>Void</button>
          <button type="button" class="btn" data-action="popup-generate-pdf" hidden>Generate PDF</button>
          <a class="btn" data-popup="download-pdf" href="#" target="_blank" rel="noopener" hidden>Download PDF</a>
          <button type="button" class="btn" data-action="popup-copy-pay-link" hidden>Copy payment link</button>
          <button type="button" class="btn btn-danger" data-action="popup-delete" hidden>Delete</button>
          <a class="btn btn-ghost" data-popup="view-full" href="#">View full invoice →</a>
        </div>
      `,
    })}

    ${entityPopupScript({ entityName: 'invoice', queryParam: 'invoice', apiPrefix: '/api/invoices', supportsCreate: true, renderBody: () => '', renderActions: () => '' })}

    <script>
      (function () {
        // ---- View popup hydration (run on open) ----
        var invoicePopup = document.getElementById('entityPopup_invoice');
        if (invoicePopup) {
          // v0.12.15: stop the shared infra's click-to-edit from
          // activating on the view-mode data-entity-field elements.
          // The invoice popup is a summary, not an edit form —
          // operators edit on the detail page. Capture phase so
          // it runs before the document-level click-to-edit handler.
          invoicePopup.addEventListener('click', function (ev) {
            var field = ev.target.closest('[data-entity-field]');
            if (field) ev.stopPropagation();
          }, true);

          // View-mode hydration, factored so it can be called from
          // BOTH the entity-popup-opened event handler (card click)
          // AND the load-time check below (?invoice=ID in the
          // URL on initial render). The shared infra's openPopup
          // dispatches the event synchronously when the auto-open
          // fires from the URL — BEFORE this IIFE runs — so without
          // the load-time check, the URL auto-open path shows raw
          // card attrs (raw integer cents, raw epoch ms) instead
          // of the formatted display.
          function hydrateInvoicePopup(card) {
            var invoiceId = card.getAttribute('data-entity-id') || '';
            var number = card.getAttribute('data-entity-number') || '';
            var customerId = card.getAttribute('data-entity-customerId') || '';
            var customerName = card.getAttribute('data-entity-customerName') || '—';
            var status = card.getAttribute('data-entity-status') || 'draft';
            var totalCents = parseInt(card.getAttribute('data-entity-totalCents') || '0', 10) || 0;
            var issuedAt = parseInt(card.getAttribute('data-entity-issuedAt') || '0', 10) || 0;
            var dueAt = parseInt(card.getAttribute('data-entity-dueAt') || '0', 10) || 0;
            var dpd = card.getAttribute('data-entity-dpd');
            var hasPdf = card.getAttribute('data-entity-hasPdf') === '1';
            var notes = card.getAttribute('data-entity-notes') || '';

            // v0.12.24 (2026-08-13) — migrated to form-parity
            // data-popup attrs (camelCase field names). The
            // shared infra's hydration copies the card's
            // data-entity-* values into the form-value textContent
            // on open; this JS overrides text + class for fields
            // that need formatted display (currency, dates, the
            // Status pill, the Customer link href).

            // Number pill (read-only). renderEntityNameField puts
            // the name in a .form-name-static div with
            // data-popup="name". The form-parity pattern.
            var numberEl = invoicePopup.querySelector('[data-entity-popup-body="view"] .form-name-static');
            if (numberEl) numberEl.textContent = number;

            // Customer link. The form-value is an <a> (helper's
            // as="a" option), so the href + textContent both
            // live on the same element. data-popup="customerName"
            // matches the field name.
            var customerEl = invoicePopup.querySelector('[data-popup="customerName"]');
            if (customerEl) {
              customerEl.textContent = customerName;
              customerEl.setAttribute('href', customerId ? '/app/customers/list?customer=' + encodeURIComponent(customerId) : '#');
            }

            // Status pill — the form-value WRAPPER (data-popup=
            // "status-pill") holds the form-parity gray pill, the
            // inner invoice-card-status element gets the per-
            // status bg + fg. The shared infra's hydration
            // updates the inner's textContent (from data-entity-
            // field="status"); we override bg/fg here.
            var statusWrap = invoicePopup.querySelector('[data-popup="status-pill"]');
            if (statusWrap) {
              var statusInner = statusWrap.querySelector('.invoice-card-status');
              if (statusInner) {
                statusInner.textContent = status;
                statusInner.setAttribute('class', 'invoice-card-status invoice-card-status-' + status);
              }
            }

            // Total — format as dollars. data-popup="totalCents"
            // matches the form-parity field name.
            var totalEl = invoicePopup.querySelector('[data-popup="totalCents"]');
            if (totalEl) {
              var d = Math.floor(totalCents / 100);
              var c = totalCents - d * 100;
              totalEl.textContent = '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
            }

            // Issued date. data-popup="issuedAt" matches the
            // form-parity field name.
            var issuedEl = invoicePopup.querySelector('[data-popup="issuedAt"]');
            if (issuedEl) {
              if (issuedAt > 0) {
                var di = new Date(issuedAt);
                issuedEl.textContent = di.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
              } else {
                issuedEl.textContent = '—';
              }
            }

            // Due date (with days-late / due-today indicator).
            // data-popup="dueAt" matches the form-parity field
            // name.
            var dueEl = invoicePopup.querySelector('[data-popup="dueAt"]');
            if (dueEl) {
              if (dueAt > 0) {
                var dd = new Date(dueAt);
                var dueStr = dd.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
                if (dpd === '' || dpd === null) {
                  dueEl.textContent = dueStr;
                } else {
                  var dpdNum = parseInt(dpd, 10);
                  if (dpdNum <= 0) {
                    dueEl.textContent = dueStr + (dpdNum === 0 ? ' · due today' : ' · due in ' + (-dpdNum) + 'd');
                  } else {
                    dueEl.textContent = dueStr + ' · ' + dpdNum + 'd late';
                    dueEl.style.color = dpdNum > 30 ? 'var(--danger)' : 'var(--amber)';
                  }
                }
              } else {
                dueEl.textContent = 'No due date';
                dueEl.style.color = 'rgba(0,0,0,0.5)';
              }
            }

            // Notes. data-popup="notes" matches the form-parity
            // field name.
            var notesEl = invoicePopup.querySelector('[data-popup="notes"]');
            if (notesEl) notesEl.textContent = notes || '—';

            // Action visibility based on status + hasPdf.
            var actions = invoicePopup.querySelector('[data-entity-popup-actions="view"]');
            if (actions) {
              var sendBtn = actions.querySelector('[data-action="popup-send"]');
              var markPaidBtn = actions.querySelector('[data-action="popup-mark-paid"]');
              var recordPaymentBtn = actions.querySelector('[data-action="popup-record-payment"]');
              var voidBtn = actions.querySelector('[data-action="popup-void"]');
              var generatePdfBtn = actions.querySelector('[data-action="popup-generate-pdf"]');
              var downloadPdfLink = actions.querySelector('[data-popup="download-pdf"]');
              var copyPayLinkBtn = actions.querySelector('[data-action="popup-copy-pay-link"]');
              var deleteBtn = actions.querySelector('[data-action="popup-delete"]');
              var viewFullLink = actions.querySelector('[data-popup="view-full"]');
              if (sendBtn) sendBtn.hidden = status !== 'draft';
              if (markPaidBtn) markPaidBtn.hidden = !(status === 'sent' || status === 'overdue');
              if (recordPaymentBtn) recordPaymentBtn.hidden = !(status === 'sent' || status === 'overdue');
              if (voidBtn) voidBtn.hidden = (status === 'void' || status === 'paid');
              if (generatePdfBtn) generatePdfBtn.hidden = false; // always available
              if (downloadPdfLink) {
                downloadPdfLink.hidden = !hasPdf;
                if (hasPdf) downloadPdfLink.setAttribute('href', '/api/invoices/' + encodeURIComponent(invoiceId) + '/pdf');
              }
              if (copyPayLinkBtn) copyPayLinkBtn.hidden = (status === 'draft' || status === 'void');
              if (deleteBtn) deleteBtn.hidden = status !== 'draft';
              if (viewFullLink) viewFullLink.setAttribute('href', '/app/customers/invoices?invoice=' + encodeURIComponent(invoiceId));
            }
          }

          invoicePopup.addEventListener('entity-popup-opened', function (e) {
            var detail = e.detail || {};
            if (detail.mode === 'create') {
              // Seed the line items editor with one empty row.
              var container = document.getElementById('line-items');
              if (container && container.children.length === 0) addLineRow();
              return;
            }
            var card = detail.card;
            if (!card) return;
            hydrateInvoicePopup(card);
          });

          // Load-time check: if the popup is already open (e.g.
          // ?invoice=ID in the URL on initial render triggered
          // an auto-open in the shared infra's <script> block
          // that runs BEFORE this IIFE), re-hydrate now. Without
          // this, the URL auto-open path shows raw card attrs
          // (raw integer cents, raw epoch ms) instead of the
          // formatted display — the entity-popup-opened event
          // already fired before this listener attached.
          if (!invoicePopup.hidden) {
            var initialSp = new URLSearchParams(window.location.search);
            var initialId = initialSp.get('invoice') || '';
            if (initialId) {
              var initialCard = document.querySelector('[data-entity-card="invoice"][data-entity-id="' + initialId.replace(/"/g, '\\"') + '"]');
              if (initialCard) hydrateInvoicePopup(initialCard);
            }
          }

          // ---- Action handlers (delegated on the popup) ----
          invoicePopup.addEventListener('click', async function (ev) {
            var btn = ev.target.closest('[data-action^="popup-"]');
            if (!btn) return;
            var action = btn.getAttribute('data-action').replace('popup-', '');
            var invoiceId = invoicePopup.dataset.entityId;
            if (!invoiceId) return;
            btn.disabled = true;
            var oldText = btn.textContent;
            try {
              if (action === 'send') {
                btn.textContent = 'Sending…';
                var res = await fetch('/api/invoices/' + encodeURIComponent(invoiceId) + '/send', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' });
                var data = await res.json().catch(function () { return {}; });
                if (res.ok) { tidyToast('Invoice sent', 'success'); setTimeout(function () { window.location.reload(); }, 500); }
                else { tidyToast(data.message || data.error || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'mark-paid') {
                btn.textContent = 'Marking…';
                var totalCents = parseInt((document.querySelector('[data-entity-id="' + invoiceId + '"]') || {}).getAttribute?.('data-entity-totalCents') || '0', 10) || 0;
                if (!confirm('Mark this invoice as paid in full? This records a $' + (totalCents / 100).toFixed(2) + ' payment as "other" (manual).')) {
                  btn.disabled = false; btn.textContent = oldText; return;
                }
                var res2 = await fetch('/api/invoices/' + encodeURIComponent(invoiceId) + '/payment', {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ amountCents: totalCents, method: 'other' })
                });
                var d2 = await res2.json().catch(function () { return {}; });
                if (res2.ok) { tidyToast('Marked as paid', 'success'); setTimeout(function () { window.location.reload(); }, 500); }
                else { tidyToast(d2.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'record-payment') {
                btn.textContent = 'Recording…';
                var totalCents2 = parseInt((document.querySelector('[data-entity-id="' + invoiceId + '"]') || {}).getAttribute?.('data-entity-totalCents') || '0', 10) || 0;
                var amount = prompt('Payment amount in cents (e.g. ' + totalCents2 + ' for full):', String(totalCents2));
                if (amount === null) { btn.disabled = false; btn.textContent = oldText; return; }
                var amountCents = parseInt(amount, 10);
                if (isNaN(amountCents) || amountCents < 1) { tidyToast('Invalid amount', 'error'); btn.disabled = false; btn.textContent = oldText; return; }
                var res3 = await fetch('/api/invoices/' + encodeURIComponent(invoiceId) + '/payment', {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ amountCents: amountCents, method: 'other' })
                });
                var d3 = await res3.json().catch(function () { return {}; });
                if (res3.ok) { tidyToast('Payment recorded', 'success'); setTimeout(function () { window.location.reload(); }, 500); }
                else { tidyToast(d3.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'void') {
                btn.textContent = 'Voiding…';
                if (!confirm("Void this invoice? You can't undo in v1.")) { btn.disabled = false; btn.textContent = oldText; return; }
                var res4 = await fetch('/api/invoices/' + encodeURIComponent(invoiceId), {
                  method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ status: 'void' })
                });
                var d4 = await res4.json().catch(function () { return {}; });
                if (res4.ok) { tidyToast('Voided', 'success'); setTimeout(function () { window.location.reload(); }, 500); }
                else { tidyToast(d4.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'generate-pdf') {
                btn.textContent = 'Rendering…';
                var res5 = await fetch('/api/invoices/' + encodeURIComponent(invoiceId) + '/pdf', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' });
                var d5 = await res5.json().catch(function () { return {}; });
                if (res5.ok) { tidyToast('PDF generated', 'success'); window.open('/api/invoices/' + encodeURIComponent(invoiceId) + '/pdf', '_blank'); setTimeout(function () { window.location.reload(); }, 700); }
                else { tidyToast(d5.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'delete') {
                btn.textContent = 'Deleting…';
                if (!confirm('Delete this draft invoice?')) { btn.disabled = false; btn.textContent = oldText; return; }
                var res6 = await fetch('/api/invoices/' + encodeURIComponent(invoiceId), { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' });
                if (res6.ok) { tidyToast('Deleted', 'success'); setTimeout(function () { window.location.href = '/app/customers/invoices'; }, 500); }
                else { var d6 = await res6.json().catch(function () { return {}; }); tidyToast(d6.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } else if (action === 'copy-pay-link') {
                var url = window.location.origin + '/pay/' + invoiceId;
                try { await navigator.clipboard.writeText(url); tidyToast('Payment link copied', 'success'); btn.disabled = false; btn.textContent = oldText; }
                catch (e) { tidyToast('Copy failed: ' + url, 'error'); btn.disabled = false; btn.textContent = oldText; }
              }
            } catch (err) {
              tidyToast('Network error', 'error');
              btn.disabled = false;
              btn.textContent = oldText;
            }
          });
        }

        // ---- Line items editor (used by the create popup) ----
        function addLineRow() {
          var container = document.getElementById('line-items');
          if (!container) return;
          var row = document.createElement('div');
          row.className = 'area-row';
          row.innerHTML =
            '<input class="form-input" type="text" name="li_description" placeholder="Description" maxlength="200" autocomplete="off" style="flex:2;" />' +
            '<input class="form-input" type="text" name="li_qty" inputmode="decimal" value="1" placeholder="Qty" style="flex:1;" />' +
            '<input class="form-input" type="text" name="li_rate" inputmode="numeric" placeholder="Rate (¢)" style="flex:1;" />' +
            '<button type="button" class="btn-remove" title="Remove line" aria-label="Remove line item">×</button>';
          row.querySelector('.btn-remove').addEventListener('click', function () { row.remove(); });
          container.appendChild(row);
        }
        document.addEventListener('click', function (ev) {
          var addBtn = ev.target.closest('#add-line');
          if (addBtn) addLineRow();
        });

        // ---- Create form submit (popup) ----
        document.addEventListener('submit', async function (e) {
          var form = e.target.closest('#invoice-create-form');
          if (!form) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating…';
          }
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
          if (rowErr) { tidyToast(rowErr, 'error'); if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; } return; }
          if (lineItems.length === 0) { tidyToast('Add at least one line item.', 'error'); if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; } return; }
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
            var data = await res.json().catch(function () { return {}; });
            if (res.ok) {
              tidyToast('Invoice created', 'success');
              setTimeout(function () { window.location.href = '/app/customers/invoices?invoice=' + data.invoice.id + '&b=' + Date.now(); }, 500);
            } else {
              tidyToast(data.message || data.error || 'Failed', 'error');
              if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; }
            }
          } catch (err) {
            tidyToast('Network error', 'error');
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create draft invoice'; }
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

export default appCustomersInvoices;
