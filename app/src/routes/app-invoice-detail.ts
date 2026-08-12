/**
 * /app/outbound/invoices/:id — Invoice detail page.
 *
 * Server-rendered HTML. Shows the invoice with line items, payments
 * history, and an action bar (Send, Mark paid, Mark void, Generate PDF,
 * Public payment link, Delete draft).
 *
 * v0.8 (week 9): first cut. Stripe Checkout button appears once Stripe
 * is wired (week 9 chunk 3) — for now, the operator can record manual
 * payments.
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appInvoiceDetail = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appInvoiceDetail.use('*', async (c, next) => {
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

appInvoiceDetail.get('/:id', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const id = c.req.param('id');
  if (!id) return c.text('missing id', 400);

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const invRows = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, orgId)))
    .limit(1);
  if (invRows.length === 0) {
    const { orgs } = await loadUserOrgs(c, user);
    const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
    const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
    return c.html(
      renderShell({
        title: 'Not found · Tidy',
        body: `<div class="shell-narrow"><span class="eyebrow">404</span><h1>Invoice not found</h1><p style="color:var(--paper-2);margin:16px 0 24px;">This invoice may have been deleted or doesn't belong to your org.</p><a class="btn" href="/app/outbound/invoices">← Back to invoices</a></div>`,
        env: 'signed-in',
        user,
        topnav: APP_TOPNAV,
      currentPath: c.req.path,
        orgs: orgs as OrgSummary[],
        trial,
      }),
      404,
      { 'Cache-Control': 'no-store' }
    );
  }
  const inv = invRows[0]!;

  const lineRows = await db
    .select()
    .from(schema.invoiceLineItems)
    .where(eq(schema.invoiceLineItems.invoiceId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  const paymentRows = await db
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.invoiceId, id));
  paymentRows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  // Customer.
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, inv.customerId))
    .limit(1);
  const customer = customerRows[0];

  // Bid (if linked).
  let bidTitle: string | null = null;
  if (inv.bidId) {
    const bidRows = await db
      .select({ title: schema.bids.title })
      .from(schema.bids)
      .where(eq(schema.bids.id, inv.bidId))
      .limit(1);
    bidTitle = bidRows[0]?.title ?? null;
  }

  const totalPaid = paymentRows
    .filter((p) => p.status === 'succeeded')
    .reduce((s, p) => s + p.amountCents, 0);
  const balance = inv.totalCents - totalPaid;

  const body = `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${statusBadge(inv.status as InvoiceStatus)} · ${lineRows.length} ${lineRows.length === 1 ? 'line item' : 'line items'}${inv.pdfR2Key ? ' · PDF ready' : ''}</span>
          <h1 style="margin-top:8px;">${escape(inv.invoiceNumber)}</h1>
          <p class="page-sub">${customer ? escape(customer.name) : 'No customer'} · Total ${formatCentsServer(inv.totalCents)}</p>
        </div>
        <div class="action-bar">
          <a class="btn" href="/app/outbound/invoices">← All invoices</a>
          ${inv.status === 'draft' ? `<button class="btn btn-primary" data-action="send">Send</button>` : ''}
          ${inv.status === 'sent' || inv.status === 'overdue' ? `<button class="btn btn-primary" data-action="record-payment">Record payment</button>` : ''}
          ${inv.status === 'sent' || inv.status === 'overdue' ? `<button class="btn" data-action="mark-paid">Mark as paid</button>` : ''}
          ${inv.status !== 'void' && inv.status !== 'paid' ? `<button class="btn btn-danger" data-action="void">Void</button>` : ''}
          <button class="btn btn-primary" data-action="generate-pdf"${lineRows.length === 0 ? ' disabled title="Add line items first"' : ''}>${inv.pdfR2Key ? 'Regenerate PDF' : 'Generate PDF'}</button>
          ${inv.pdfR2Key ? `<a class="btn" href="/api/invoices/${escape(inv.id)}/pdf" target="_blank" rel="noopener">Download PDF</a>` : ''}
          ${inv.status !== 'draft' && inv.status !== 'void' ? `<button class="btn" data-action="copy-pay-link">Copy payment link</button>` : ''}
          ${inv.status === 'draft' ? `<button class="btn btn-danger" data-action="delete">Delete</button>` : ''}
        </div>
      </div>

      <div class="cream-section" style="margin-top:24px;">
      <div class="detail-grid">
        <div>
          <div class="detail-section">
            <h2>Summary</h2>
            <div class="kv-grid">
              <div class="kv">
                <span class="kv-label">Status</span>
                <span class="kv-value">${statusBadge(inv.status as InvoiceStatus)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Total</span>
                <span class="kv-value mono">${formatCentsServer(inv.totalCents)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Paid</span>
                <span class="kv-value mono">${formatCentsServer(totalPaid)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Balance</span>
                <span class="kv-value mono">${formatCentsServer(balance)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Issued</span>
                <span class="kv-value">${formatDate(inv.createdAt instanceof Date ? inv.createdAt.toISOString() : inv.createdAt)}</span>
              </div>
              <div class="kv">
                <span class="kv-label">Due</span>
                <span class="kv-value">${formatDate(inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate)}</span>
              </div>
              ${inv.paidAt ? `<div class="kv">
                <span class="kv-label">Paid at</span>
                <span class="kv-value">${formatDate(inv.paidAt instanceof Date ? inv.paidAt.toISOString() : inv.paidAt)}</span>
              </div>` : ''}
            </div>
          </div>

          <div class="detail-section">
            <h2>Line items</h2>
            ${lineRows.length === 0 ? '<p style="color:rgba(0,0,0,0.6);">No line items.</p>' : `
            <table class="table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th style="text-align:right;">Qty</th>
                  <th style="text-align:right;">Rate</th>
                  <th style="text-align:right;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${lineRows.map((li) => {
                  const qty = (li.qtyX100 / 100).toFixed(2);
                  return `
                  <tr>
                    <td>${escape(li.description)}</td>
                    <td class="mono" style="text-align:right;">${qty}</td>
                    <td class="mono" style="text-align:right;">${formatCentsServer(li.rateCents)}</td>
                    <td class="mono" style="text-align:right;">${formatCentsServer(li.totalCents)}</td>
                  </tr>`;
                }).join('')}
              </tbody>
              <tfoot>
                ${inv.taxCents > 0 ? `
                <tr>
                  <td colspan="3" style="text-align:right;color:rgba(0,0,0,0.7);">Subtotal</td>
                  <td class="mono" style="text-align:right;">${formatCentsServer(inv.subtotalCents)}</td>
                </tr>
                <tr>
                  <td colspan="3" style="text-align:right;color:rgba(0,0,0,0.7);">Tax</td>
                  <td class="mono" style="text-align:right;">${formatCentsServer(inv.taxCents)}</td>
                </tr>` : ''}
                <tr>
                  <td colspan="3" style="text-align:right;font-weight:600;">Total</td>
                  <td class="mono" style="text-align:right;font-weight:600;">${formatCentsServer(inv.totalCents)}</td>
                </tr>
              </tfoot>
            </table>`}
          </div>

          <div class="detail-section">
            <h2>Payments</h2>
            ${paymentRows.length === 0 ? '<p style="color:rgba(0,0,0,0.6);">No payments yet.</p>' : `
            <table class="table">
              <thead>
                <tr>
                  <th>Method</th>
                  <th style="text-align:right;">Amount</th>
                  <th>Status</th>
                  <th>Recorded</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${paymentRows.map((p) => `
                <tr data-payment-id="${escape(p.id)}">
                  <td>${escape(p.method ?? '—')}</td>
                  <td class="mono" style="text-align:right;">${formatCentsServer(p.amountCents)}</td>
                  <td><span class="badge badge-${p.status === 'succeeded' ? 'won' : p.status === 'failed' ? 'lost' : 'sent'}">${escape(p.status)}</span></td>
                  <td>${formatDate(p.paidAt instanceof Date ? p.paidAt.toISOString() : (p.createdAt instanceof Date ? p.createdAt.toISOString() : null))}</td>
                  <td>${p.status === 'succeeded' ? `<button class="btn btn-sm btn-danger" data-action="void-payment" data-payment-id="${escape(p.id)}">Void</button>` : ''}</td>
                </tr>
                `).join('')}
              </tbody>
            </table>`}
          </div>
        </div>

        <div>
          <div class="cream-card-sm" style="margin-bottom:20px;">
            <div class="card-label">Customer</div>
            ${customer ? `
              <div class="card-value">${escape(customer.name)}</div>
              ${customer.contactName ? `<div class="card-sub">${escape(customer.contactName)}</div>` : ''}
              ${customer.address ? `<div class="card-sub">${escape(customer.address)}</div>` : ''}
              ${customer.contactEmail ? `<div class="card-sub"><a href="mailto:${escape(customer.contactEmail)}">${escape(customer.contactEmail)}</a></div>` : ''}
              ${customer.contactPhone ? `<div class="card-sub mono">${escape(customer.contactPhone)}</div>` : ''}
            ` : '<div class="card-sub" style="color:rgba(0,0,0,0.6)">No customer attached.</div>'}
          </div>
          ${bidTitle ? `<div class="cream-card-sm" style="margin-bottom:20px;">
            <div class="card-label">From bid</div>
            <div class="card-value" style="font-size:16px;">${escape(bidTitle)}</div>
            <div class="card-sub"><a href="/app/pipeline/bids/${escape(inv.bidId ?? '')}">View bid →</a></div>
          </div>` : ''}
          ${inv.notes ? `<div class="cream-card-sm" style="margin-bottom:20px;">
            <div class="card-label">Notes</div>
            <div class="card-sub" style="white-space:pre-wrap;">${escape(inv.notes)}</div>
          </div>` : ''}
        </div>
      </div>

      <div class="footer">
        <div>Invoice ID: <span class="mono">${escape(inv.id)}</span></div>
        <div><a href="/app/outbound/invoices">All invoices</a></div>
      </div>
      </div>
    </div>

    <script>
      (function () {
        var invoiceId = ${JSON.stringify(inv.id)};
        function escape(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

        document.querySelectorAll('[data-action]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var action = btn.getAttribute('data-action');
            if (action === 'send') {
              btn.disabled = true;
              var oldText = btn.textContent; btn.textContent = 'Sending…';
              try {
                var res = await fetch('/api/invoices/' + invoiceId + '/send', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
                var data = await res.json();
                if (res.ok) { tidyToast('Invoice sent', 'success'); setTimeout(function () { window.location.reload(); }, 400); }
                else { tidyToast(data.message || data.error || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldText; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; btn.textContent = oldText; }
            } else if (action === 'mark-paid') {
              if (!confirm('Mark this invoice as paid in full? This records a $' + (${JSON.stringify(inv.totalCents)} / 100).toFixed(2) + ' payment as "other" (manual).')) return;
              btn.disabled = true;
              try {
                var res2 = await fetch('/api/invoices/' + invoiceId + '/payment', {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ amountCents: ${JSON.stringify(inv.totalCents)}, method: 'other' })
                });
                var d2 = await res2.json();
                if (res2.ok) { tidyToast('Marked as paid', 'success'); setTimeout(function () { window.location.reload(); }, 400); }
                else { tidyToast(d2.message || 'Failed', 'error'); btn.disabled = false; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; }
            } else if (action === 'void') {
              if (!confirm('Void this invoice? You can\\'t undo in v1.')) return;
              btn.disabled = true;
              try {
                var res3 = await fetch('/api/invoices/' + invoiceId, {
                  method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ status: 'void' })
                });
                var d3 = await res3.json();
                if (res3.ok) { tidyToast('Voided', 'success'); setTimeout(function () { window.location.reload(); }, 400); }
                else { tidyToast(d3.message || 'Failed', 'error'); btn.disabled = false; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; }
            } else if (action === 'generate-pdf') {
              btn.disabled = true;
              var oldT = btn.textContent; btn.textContent = 'Rendering…';
              try {
                var res4 = await fetch('/api/invoices/' + invoiceId + '/pdf', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
                var d4 = await res4.json();
                if (res4.ok) { tidyToast('PDF generated', 'success'); window.open('/api/invoices/' + invoiceId + '/pdf', '_blank'); setTimeout(function () { window.location.reload(); }, 600); }
                else { tidyToast(d4.message || 'Failed', 'error'); btn.disabled = false; btn.textContent = oldT; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; btn.textContent = oldT; }
            } else if (action === 'delete') {
              if (!confirm('Delete this draft invoice?')) return;
              btn.disabled = true;
              try {
                var res5 = await fetch('/api/invoices/' + invoiceId, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
                if (res5.ok) { tidyToast('Deleted', 'success'); setTimeout(function () { window.location.href = '/app/outbound/invoices'; }, 500); }
                else { var d5 = await res5.json().catch(function () { return {}; }); tidyToast(d5.message || 'Failed', 'error'); btn.disabled = false; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; }
            } else if (action === 'copy-pay-link') {
              var url = window.location.origin + '/pay/' + invoiceId;
              try { await navigator.clipboard.writeText(url); tidyToast('Payment link copied to clipboard', 'success'); } catch (e) { tidyToast('Copy failed: ' + url, 'error'); }
            } else if (action === 'record-payment') {
              var amount = prompt('Payment amount in cents (e.g. ' + ${JSON.stringify(inv.totalCents)} + ' for full):', String(${JSON.stringify(inv.totalCents)}));
              if (amount === null) return;
              var amountCents = parseInt(amount, 10);
              if (isNaN(amountCents) || amountCents < 1) { tidyToast('Invalid amount', 'error'); return; }
              btn.disabled = true;
              try {
                var res6 = await fetch('/api/invoices/' + invoiceId + '/payment', {
                  method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ amountCents: amountCents, method: 'other' })
                });
                var d6 = await res6.json();
                if (res6.ok) { tidyToast('Payment recorded', 'success'); setTimeout(function () { window.location.reload(); }, 400); }
                else { tidyToast(d6.message || 'Failed', 'error'); btn.disabled = false; }
              } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; }
            }
          });
        });

        // Void payment.
        document.addEventListener('click', async function (ev) {
          var btn = ev.target.closest('[data-action="void-payment"]');
          if (!btn) return;
          var paymentId = btn.getAttribute('data-payment-id');
          if (!paymentId) return;
          if (!confirm('Void this payment?')) return;
          btn.disabled = true;
          try {
            var res = await fetch('/api/invoices/' + invoiceId + '/payment/' + paymentId, { method: 'DELETE', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
            if (res.ok) { tidyToast('Payment voided', 'success'); setTimeout(function () { window.location.reload(); }, 400); }
            else { var d = await res.json().catch(function () { return {}; }); tidyToast(d.message || 'Failed', 'error'); btn.disabled = false; }
          } catch (e) { tidyToast('Network error', 'error'); btn.disabled = false; }
        });
      })();
    </script>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: `${inv.invoiceNumber} · Tidy`,
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appInvoiceDetail;
