/**
 * /pay/:invoiceId — public customer payment page.
 *
 * No auth. Loads the invoice via /api/invoices/:id/public and renders
 * a clean, mobile-friendly payment page with a "Pay with card" button
 * that opens a Stripe-hosted Checkout session.
 *
 * The /pay/:id page is what the operator emails/SMSes to their customer.
 * No Tidy login required from the customer.
 *
 * States:
 *   - draft   → 404 (operator hasn't sent the invoice yet)
 *   - void    → "This invoice is no longer valid."
 *   - paid    → "Thank you — this invoice is paid." + payment date
 *   - sent / overdue → the payment form
 *   - if ?status=success in the URL after Stripe redirect, show a
 *     "Thanks — your payment is processing" state (the webhook will
 *     flip the invoice to paid within a few seconds)
 *   - if ?status=cancel in the URL, show the form again with a note
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { eq } from 'drizzle-orm';
import { escape } from '../lib/page';
import type { Env } from '../lib/env';

const pay = new Hono<{ Bindings: Env }>();

function formatCentsHtml(cents: number): string {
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

const PUBLIC_CSS = `
  :root {
    --ink: #241538;
    --ink-2: #2e1a45;
    --paper: #F5EFE6;
    --paper-2: #D4CABA;
    --paper-3: #8B7E70;
    --primary: #663399;
    --primary-deep: #4F2670;
    --amber: #E8B847;
    --rule: rgba(245, 239, 230, 0.12);
    --rule-strong: rgba(245, 239, 230, 0.22);
    --success: #6B9E6E;
    --danger: #C75A3C;
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    font-size: 16px;
    line-height: 1.6;
    color: var(--paper);
    background: var(--ink);
    min-height: 100vh;
    background-image:
      radial-gradient(ellipse 80% 60% at 80% 0%, rgba(102, 51, 153, 0.10), transparent 60%),
      radial-gradient(ellipse 60% 50% at 0% 100%, rgba(212, 160, 85, 0.05), transparent 60%);
  }
  .shell { max-width: 640px; margin: 0 auto; padding: 48px 24px 64px; }
  .brand {
    display: inline-flex; align-items: baseline; gap: 0;
    font-family: 'Outfit', 'Inter', system-ui, -apple-system, sans-serif;
    font-size: 22px; font-weight: 700; letter-spacing: 0.01em;
    color: var(--amber); text-decoration: none; margin-bottom: 32px;
  }
  .brand-mark {
    display: inline-block;
    background: transparent; width: auto; height: auto; border-radius: 0;
    color: var(--amber); font-weight: 800; font-size: 22px; line-height: 1;
    font-family: 'Outfit', 'Inter', system-ui, sans-serif;
  }
  .brand-wordmark { display: inline-block; color: var(--amber); font-family: 'Outfit', 'Inter', system-ui, sans-serif; font-weight: 700; font-size: 22px; line-height: 1; letter-spacing: 0.01em; }
  /* Per-letter brush-in animation — matches the marketing site + sign-in
     form so the logo brushes in left-to-right on page load. Self-contained
     here because pay.ts renders without renderShell's bundled CSS. */
  .brand-mark .char, .brand-wordmark .char {
    display: inline-block;
    transform-origin: 50% 50%;
    animation: brushInPublic 0.45s ease-out 0.18s both;
  }
  .brand-mark .char { animation-delay: 0.05s; }
  .brand-wordmark .char:nth-child(1) { animation-delay: 0.18s; }
  .brand-wordmark .char:nth-child(2) { animation-delay: 0.28s; }
  .brand-wordmark .char:nth-child(3) { animation-delay: 0.38s; }
  .brand-wordmark .char:nth-child(4) { animation-delay: 0.48s; }
  .brand-wordmark .char:nth-child(5) { animation-delay: 0.58s; }
  @keyframes brushInPublic {
    0%   { transform: scale(0.6) translateY(8px); opacity: 0; filter: blur(2px); }
    60%  { opacity: 1; filter: blur(0); }
    100% { transform: scale(1) translateY(0); opacity: 1; filter: blur(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .brand-mark .char, .brand-wordmark .char {
      animation: none;
    }
  }
  h1 { font-family: 'Fraunces', Georgia, serif; font-size: 32px; margin: 0 0 8px; font-weight: 500; }
  .eyebrow {
    font-family: ui-monospace, 'JetBrains Mono', monospace;
    font-size: 11px; font-weight: 500; letter-spacing: 0.18em;
    text-transform: uppercase; color: var(--amber);
  }
  .card {
    background: var(--ink-2);
    border: 1px solid var(--rule);
    border-radius: 16px;
    padding: 28px 32px;
    margin-top: 24px;
  }
  .amount {
    font-family: 'Fraunces', Georgia, serif;
    font-size: 48px; font-weight: 500;
    letter-spacing: -0.02em;
    color: var(--paper);
    margin: 8px 0 0;
  }
  .amount-paid { color: var(--success); }
  .line-item {
    display: flex; justify-content: space-between; align-items: baseline;
    padding: 10px 0; border-bottom: 1px solid var(--rule);
    font-size: 14px;
  }
  .line-item:last-child { border-bottom: 0; }
  .line-item .name { color: var(--paper); flex: 1; }
  .line-item .qty { color: var(--paper-3); font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 12px; margin: 0 12px; }
  .line-item .total { color: var(--paper); font-family: ui-monospace, 'JetBrains Mono', monospace; }
  .totals { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--rule); }
  .totals .row { display: flex; justify-content: space-between; font-size: 14px; padding: 4px 0; color: var(--paper-2); }
  .totals .row.grand { color: var(--paper); font-weight: 600; font-size: 18px; padding-top: 12px; margin-top: 8px; border-top: 1px solid var(--rule); }
  .totals .row.grand .amount-line { color: var(--primary); font-family: 'Fraunces', Georgia, serif; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center;
    gap: 8px;
    padding: 14px 20px;
    border-radius: 8px;
    font-weight: 600; font-size: 15px;
    border: 1px solid var(--rule-strong);
    background: transparent;
    color: var(--paper);
    cursor: pointer;
    text-decoration: none;
    transition: all 200ms ease;
    font-family: inherit;
    width: 100%;
  }
  .btn-primary {
    background: var(--primary); color: var(--paper);
    border-color: var(--primary);
  }
  .btn-primary:hover { background: var(--primary-deep); border-color: var(--primary-deep); }
  .btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
  .status-banner {
    padding: 12px 16px;
    border-radius: 10px;
    margin-bottom: 24px;
    font-size: 14px;
  }
  .status-success { background: rgba(107, 158, 110, 0.12); border: 1px solid var(--success); color: var(--paper); }
  .status-info { background: rgba(212, 160, 85, 0.10); border: 1px solid var(--amber); color: var(--paper); }
  .status-error { background: rgba(199, 90, 60, 0.10); border: 1px solid var(--danger); color: var(--paper); }
  .footer {
    margin-top: 48px;
    padding-top: 24px;
    border-top: 1px solid var(--rule);
    font-size: 13px; color: var(--paper-3);
    text-align: center;
  }
  .meta { color: var(--paper-2); font-size: 14px; margin: 8px 0 0; }
  @media (max-width: 600px) {
    .shell { padding: 32px 20px 48px; }
    .card { padding: 20px 22px; }
    h1 { font-size: 26px; }
    .amount { font-size: 36px; }
  }
`;

pay.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!id) return c.html(renderError('Invalid payment link.', 'No invoice id.'), 400);

  const db = getDb(c.env.DB);
  const invRows = await db
    .select()
    .from(schema.invoices)
    .where(eq(schema.invoices.id, id))
    .limit(1);
  if (invRows.length === 0) {
    return c.html(renderError('Invoice not found.', 'Check the link in your email or contact us for a new one.'), 404);
  }
  const inv = invRows[0]!;

  if (inv.status === 'draft') {
    return c.html(renderError('This invoice isn\'t ready yet.', 'The operator hasn\'t sent it. Refresh in a few minutes, or reach out.'), 409);
  }

  const lineRows = await db
    .select()
    .from(schema.invoiceLineItems)
    .where(eq(schema.invoiceLineItems.invoiceId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  // Load customer + org for the bill-to / "From" blocks.
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, inv.customerId))
    .limit(1);
  const customer = customerRows[0]!;

  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, inv.orgId))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'Tidy';

  const status = c.req.query('status');
  const sessionId = c.req.query('session_id');

  // Top status banner.
  let banner = '';
  if (status === 'success' || inv.status === 'paid') {
    banner = `<div class="status-banner status-success">
      ${inv.status === 'paid'
        ? '✓ Payment received. Thank you!'
        : '✓ Payment received. Your invoice will be marked as paid within a few seconds — refresh to see the updated status.'}
    </div>`;
  } else if (status === 'cancel') {
    banner = `<div class="status-banner status-info">Payment cancelled. You can try again below.</div>`;
  }

  const isPaid = inv.status === 'paid';
  const isVoid = inv.status === 'void';
  const isPayable = !isPaid && !isVoid;

  const lineItemsHtml = lineRows.length === 0
    ? '<p style="color:var(--paper-3)">No line items.</p>'
    : lineRows.map((li) => {
        const qty = (li.qtyX100 / 100).toFixed(2);
        return `<div class="line-item">
          <span class="name">${escape(li.description)}</span>
          <span class="qty">${qty} × ${formatCentsHtml(li.rateCents)}</span>
          <span class="total">${formatCentsHtml(li.totalCents)}</span>
        </div>`;
      }).join('');

  const dueDate = inv.dueDate ? (inv.dueDate instanceof Date ? inv.dueDate : new Date(inv.dueDate)) : null;
  const dueDateHtml = dueDate
    ? `<p class="meta">Due ${formatDate(dueDate.toISOString())}</p>`
    : '';

  const totalsHtml = `
    <div class="totals">
      <div class="row"><span>Subtotal</span><span class="mono">${formatCentsHtml(inv.subtotalCents)}</span></div>
      ${inv.taxCents > 0 ? `<div class="row"><span>Tax</span><span class="mono">${formatCentsHtml(inv.taxCents)}</span></div>` : ''}
      <div class="row grand"><span>Total</span><span class="amount-line mono">${formatCentsHtml(inv.totalCents)}</span></div>
    </div>`;

  let actionHtml = '';
  if (isVoid) {
    actionHtml = `<div class="status-banner status-error">This invoice has been voided. Please contact ${escape(orgName)} for a new one.</div>`;
  } else if (isPaid) {
    actionHtml = `<p style="text-align:center;color:var(--success);font-weight:500;margin:24px 0 0;">Paid on ${formatDate(inv.paidAt instanceof Date ? inv.paidAt.toISOString() : (inv.paidAt ?? null))}</p>`;
  } else {
    actionHtml = `<button class="btn btn-primary" id="pay-btn">Pay ${formatCentsHtml(inv.totalCents)} with card</button>
      <p style="text-align:center;color:var(--paper-3);font-size:12px;margin:16px 0 0;">Secured by Stripe. You won't be charged twice for the same session.</p>`;
  }

  const body = `
    <div class="shell">
      <a class="brand" href="${escape(c.env.STRIPE_PUBLIC_URL ?? 'https://tidyhq.app')}">
        <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
        <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
      </a>
      ${banner}
      <h1>Invoice ${escape(inv.invoiceNumber)}</h1>
      <p class="meta">From ${escape(orgName)} to ${escape(customer.name)} · Issued ${formatDate(inv.createdAt instanceof Date ? inv.createdAt.toISOString() : (inv.createdAt ?? null))}</p>
      ${dueDateHtml}

      <div class="card">
        <div class="eyebrow">Amount ${isPaid ? 'paid' : 'due'}</div>
        <div class="amount ${isPaid ? 'amount-paid' : ''}">${formatCentsHtml(inv.totalCents)}</div>
        ${lineItemsHtml}
        ${totalsHtml}
        ${actionHtml}
      </div>

      <div class="footer">
        <div>Powered by <a href="https://tidyhq.app" style="color:var(--paper-2);">Tidy</a></div>
      </div>
    </div>

    <script>
      (function () {
        var btn = document.getElementById('pay-btn');
        if (!btn) return;
        btn.addEventListener('click', async function () {
          btn.disabled = true;
          var oldText = btn.textContent;
          btn.textContent = 'Opening secure checkout…';
          try {
            var res = await fetch('/api/stripe/invoices/${escape(inv.id)}/public-checkout', {
              method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
            });
            var data = await res.json();
            if (res.ok && data.url) {
              window.location.href = data.url;
            } else {
              btn.disabled = false;
              btn.textContent = oldText;
              alert(data.message || data.error || 'Could not start checkout. Please try again or contact us.');
            }
          } catch (err) {
            btn.disabled = false;
            btn.textContent = oldText;
            alert('Network error. Please try again.');
          }
        });
      })();
    </script>
  `;

  return c.html(renderShellPublic(body, `${orgName} · Invoice ${inv.invoiceNumber}`), 200, { 'Cache-Control': 'no-store' });
});

function renderShellPublic(body: string, title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#241538" />
  <title>${escape(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='6' fill='%23663399'/><text x='50%25' y='58%25' text-anchor='middle' font-family='Georgia,serif' font-size='22' font-weight='700' fill='%23F5EFE6'>T</text></svg>" />
  <style>${PUBLIC_CSS}</style>
</head>
<body>
  <main>
    ${body}
  </main>
</body>
</html>`;
}

function renderError(title: string, message: string): string {
  const body = `
    <div class="shell">
      <a class="brand">
        <span class="brand-mark" aria-hidden="true"><span class="char">T</span></span>
        <span class="brand-wordmark" aria-hidden="true"><span class="char">i</span><span class="char">d</span><span class="char">y</span><span class="char">O</span><span class="char">S</span></span>
      </a>
      <h1>${escape(title)}</h1>
      <p class="meta">${escape(message)}</p>
    </div>
  `;
  return renderShellPublic(body, `Tidy · ${title}`);
}

export default pay;
