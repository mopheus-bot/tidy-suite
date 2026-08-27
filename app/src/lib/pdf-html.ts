/**
 * Tidy PDF — HTML renderer.
 *
 * **Why this exists (v0.11.14 hotfix, 2026-08-26):** the v5 PDF master
 * (in `app/src/lib/pdf-v5.tsx`) uses @react-pdf/renderer, which depends
 * on Facebook's Yoga flexbox engine — a WebAssembly module that requires
 * runtime WASM code generation. Cloudflare Workers (V8 isolates) disallow
 * `WebAssembly.instantiate()` by default. The v5 design work is preserved
 * as the design spec in `pdf-v5.tsx` (the 33 approved variants are still
 * runnable offline via `pnpm exec tsx scripts/render-v5-all.mjs`).
 *
 * **The HTML fix:** instead of producing binary PDF in the Worker (which
 * we can't do without WASM), the route now returns a self-contained HTML
 * page that renders the same TidySuite design in the browser. The page
 * includes a "Print to PDF" button (calls `window.print()`); the browser's
 * built-in print dialog handles the actual PDF generation with whatever
 * paper size / margins the user picks. For most customers this is
 * indistinguishable from a server-rendered PDF — the visual design is
 * identical, the brand is identical, and the user gets a real PDF
 * downloaded.
 *
 * **The visual design is locked to v5** (TidySuite wordmark, chip section
 * markers, bordered totals callout, line-item rows, status pill, etc.).
 * If you change the v5 PDF design, change the HTML here to match. The
 * shared design constants (colors, fonts, sizes) are in this file; the
 * v5 file has its own copy in `pdf-v5.tsx`. Keep them in sync.
 *
 * **Inputs** match the v5 wrappers (ProposalInputV5 / InvoiceInputV5 /
 * ContractInputV5 from pdf-v5.tsx) so the existing call sites in
 * `bid-pdf-preview.ts`, `bids.ts`, and `invoices.ts` work without
 * changes. The route layer is the only thing that needs updating:
 * the response Content-Type changes from `application/pdf` to
 * `text/html; charset=utf-8`.
 *
 * **Print optimization:** the `@page` rule sets US Letter, 0 margin
 * (the body has its own 56pt padding to match the v5 design). The
 * "Print to PDF" button is hidden via `@media print { display: none }`.
 * The status pill, totals callout, signature lines, and chip section
 * markers all print correctly.
 */

// =============================================================================
// Brand palette (locked 2026-08-25; mirrors pdf-v5.tsx)
// =============================================================================

const INK = '#241538';
const INK_SOFT = '#4d4258';
const PAPER = '#FDFBF6';
const PAPER_DEEP = '#efe7d9';
const PRIMARY = '#663399';
const PRIMARY_DEEP = '#4a2280';
const HAIRLINE = '#c7beb1';
const MUTED = '#807366';
const SUCCESS = '#2e8050';
const DANGER = '#c74534';

// =============================================================================
// Shared helpers
// =============================================================================

function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatHoursX100(hoursX100: number): string {
  return `${(hoursX100 / 100).toFixed(2)}h`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// =============================================================================
// Shared CSS (inlined into every page for self-contained print/PDF output)
// =============================================================================

const SHARED_CSS = `
  @page { size: letter; margin: 0; }
  html, body { margin: 0; padding: 0; }
  body {
    background: ${PAPER};
    color: ${INK};
    font-family: 'Helvetica', 'Arial', sans-serif;
    font-size: 10pt;
    line-height: 1.4;
    padding: 56pt 56pt 64pt 56pt;
    max-width: 8.5in;
    margin: 0 auto;
    box-sizing: border-box;
  }
  .print-button {
    position: fixed;
    top: 16px;
    right: 16px;
    background: ${PRIMARY};
    color: ${PAPER};
    border: none;
    padding: 10px 18px;
    border-radius: 4px;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.3px;
    cursor: pointer;
    z-index: 100;
    box-shadow: 0 2px 6px rgba(0,0,0,0.15);
  }
  .print-button:hover { background: ${PRIMARY_DEEP}; }
  .print-button:active { transform: translateY(1px); }
  @media print {
    .print-button { display: none !important; }
    body { padding: 56pt 56pt 64pt 56pt; max-width: none; }
  }
  .wordmark-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
  .wordmark { display: flex; align-items: center; }
  .wordmark-mono {
    width: 24px; height: 24px;
    background: ${PRIMARY};
    border-radius: 4px;
    display: flex; align-items: center; justify-content: center;
    color: ${PAPER};
    font-weight: 700;
    font-size: 14px;
    line-height: 1;
  }
  .wordmark-text {
    font-family: 'Times New Roman', 'Times', serif;
    font-style: italic;
    font-weight: 700;
    font-size: 22px;
    color: ${INK};
    margin-left: 8px;
  }
  .date-text { font-size: 9pt; color: ${MUTED}; }
  .title {
    font-family: 'Times New Roman', 'Times', serif;
    font-style: italic;
    font-weight: 700;
    font-size: 32px;
    color: ${INK};
    margin: 0 0 4px 0;
    line-height: 1.1;
  }
  .title-rule { border-bottom: 1.2px solid ${PRIMARY}; margin-bottom: 10px; }
  .customer-name { font-size: 16px; font-weight: 700; color: ${INK}; margin: 0 0 2px 0; }
  .site-address { font-size: 10pt; color: ${INK_SOFT}; margin: 0 0 6px 0; }
  .chip-row { margin-top: 14px; margin-bottom: 8px; }
  .chip {
    display: inline-block;
    background: ${PRIMARY_DEEP};
    color: ${PAPER};
    padding: 4px 8px;
    border-radius: 2px;
    font-size: 8pt;
    font-weight: 700;
    letter-spacing: 0.8px;
    text-transform: uppercase;
  }
  .line-items { border-top: 0.8px solid ${INK}; }
  .line-item {
    padding: 6px 0;
    border-bottom: 0.3px solid ${HAIRLINE};
  }
  .line-item-main { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
  .line-item-desc { font-size: 11pt; font-weight: 700; color: ${INK}; flex: 1; }
  .line-item-freq { font-size: 9pt; color: ${MUTED}; white-space: nowrap; }
  .line-item-price { font-size: 11pt; font-weight: 700; color: ${INK}; min-width: 60px; text-align: right; white-space: nowrap; }
  .line-item-sub { font-size: 8pt; color: ${MUTED}; margin-top: 2px; margin-left: 4px; }
  .bullet-item { display: flex; margin-bottom: 4px; }
  .bullet-glyph { font-size: 10pt; color: ${PRIMARY}; width: 16px; flex-shrink: 0; }
  .bullet-text { font-size: 10pt; color: ${INK_SOFT}; flex: 1; line-height: 1.4; }
  .totals-wrap { display: flex; justify-content: flex-end; margin: 14px 0; }
  .totals-callout {
    width: 240px;
    background: ${PAPER_DEEP};
    border: 0.8px solid ${PRIMARY};
    border-radius: 4px;
    padding: 12px;
    box-sizing: border-box;
  }
  .totals-sub-row { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .totals-sub-label { font-size: 10pt; color: ${INK_SOFT}; }
  .totals-sub-value { font-size: 10pt; color: ${INK}; }
  .totals-total-row { display: flex; justify-content: space-between; align-items: baseline; margin-top: 4px; }
  .totals-total-label { font-size: 12pt; font-weight: 700; color: ${INK}; }
  .totals-total-value {
    font-family: 'Times New Roman', 'Times', serif;
    font-style: italic;
    font-weight: 700;
    font-size: 22px;
    color: ${PRIMARY};
  }
  .sig-row { display: flex; justify-content: space-between; gap: 16px; margin-top: 28px; margin-bottom: 18px; }
  .sig-col { width: 45%; }
  .sig-label { font-size: 8pt; font-weight: 700; color: ${MUTED}; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 22px; }
  .sig-line { border-bottom: 0.6px solid ${INK_SOFT}; margin-bottom: 4px; min-height: 24px; }
  .from-rule { border-top: 0.3px solid ${HAIRLINE}; margin: 8px 0; }
  .from-company { font-family: 'Times New Roman', 'Times', serif; font-style: italic; text-align: right; color: ${INK}; }
  .from-contact { font-size: 9pt; color: ${MUTED}; text-align: right; margin-top: 2px; }
  .footer-rule { border-top: 0.5px solid ${HAIRLINE}; padding-top: 8px; display: flex; justify-content: space-between; margin-top: 24px; }
  .footer-brand { font-size: 8pt; font-weight: 700; color: ${PRIMARY}; }
  .footer-page { font-size: 8pt; color: ${MUTED}; }
  .status-pill {
    display: inline-block;
    padding: 4px 10px;
    border-radius: 12px;
    color: ${PAPER};
    font-size: 8pt;
    font-weight: 700;
    letter-spacing: 0.5px;
    text-transform: uppercase;
  }
  .status-pill.draft { background: ${MUTED}; }
  .status-pill.sent { background: ${PRIMARY}; }
  .status-pill.paid { background: ${SUCCESS}; }
  .status-pill.overdue { background: ${DANGER}; }
  .status-pill.void { background: ${MUTED}; }
  .two-col { display: flex; margin-bottom: 14px; gap: 16px; }
  .col-left { flex: 1; }
  .col-right { width: 200px; display: flex; flex-direction: column; align-items: flex-end; }
  .meta-key { font-size: 7pt; font-weight: 700; color: ${MUTED}; text-transform: uppercase; margin-bottom: 2px; letter-spacing: 0.5px; }
  .meta-value { font-size: 10pt; text-align: right; margin-bottom: 6px; color: ${INK}; }
  .parties-row { display: flex; margin: 10px 0 14px 0; gap: 16px; }
  .party-block { flex: 1; }
  .party-header { font-size: 7pt; font-weight: 700; color: ${MUTED}; text-transform: uppercase; margin-bottom: 4px; letter-spacing: 0.5px; }
  .party-name-large { font-size: 13pt; font-weight: 700; color: ${INK}; margin-bottom: 2px; }
  .party-detail { font-size: 9pt; color: ${INK_SOFT}; margin-bottom: 1px; }
  .meta-table { display: flex; margin: 10px 0 14px 0; padding-top: 10px; border-top: 0.3px solid ${HAIRLINE}; gap: 16px; }
  .meta-col { flex: 1; }
  .status-row { display: flex; justify-content: flex-end; margin-bottom: 10px; }
`;

const PRINT_BUTTON = `<button class="print-button" onclick="window.print()" type="button">Print to PDF</button>`;

// =============================================================================
// Shared components
// =============================================================================

function wordmarkHTML(): string {
  return `<div class="wordmark">
    <div class="wordmark-mono">T</div>
    <div class="wordmark-text">TidySuite</div>
  </div>`;
}

function headerHTML(dateStr: string): string {
  return `<div class="wordmark-row">
    ${wordmarkHTML()}
    <div class="date-text">${escapeHtml(dateStr)}</div>
  </div>`;
}

function footerHTML(pageNumber: number, totalPages: number): string {
  return `<div class="footer-rule">
    <div class="footer-brand">TidySuite</div>
    <div class="footer-page">Page ${pageNumber} of ${totalPages}</div>
  </div>`;
}

function chipHTML(label: string): string {
  return `<div class="chip-row"><span class="chip">${escapeHtml(label)}</span></div>`;
}

function lineItemRowHTML(item: V3LineItemLike): string {
  const count = item.count ?? 1;
  const sub = `x${count} · ${item.sqft.toLocaleString('en-US')} sqft · ${formatHoursX100(item.hoursX100)} · ${formatCents(item.rateCentsPerHour)}/hr`;
  return `<div class="line-item">
    <div class="line-item-main">
      <div class="line-item-desc">${escapeHtml(item.description)}</div>
      ${item.freq ? `<div class="line-item-freq">${escapeHtml(item.freq)}</div>` : ''}
      <div class="line-item-price">${escapeHtml(formatCents(item.totalCents))}</div>
    </div>
    <div class="line-item-sub">${escapeHtml(sub)}</div>
  </div>`;
}

function bulletListHTML(items: string[]): string {
  return `<div>${items
    .map(
      (item) =>
        `<div class="bullet-item"><div class="bullet-glyph">—</div><div class="bullet-text">${escapeHtml(item)}</div></div>`,
    )
    .join('')}</div>`;
}

function totalsCalloutHTML(totalLabel: string, totalCents: number, subtotalCents?: number): string {
  return `<div class="totals-wrap">
    <div class="totals-callout">
      ${subtotalCents !== undefined
        ? `<div class="totals-sub-row">
            <div class="totals-sub-label">Subtotal</div>
            <div class="totals-sub-value">${escapeHtml(formatCents(subtotalCents))}</div>
          </div>`
        : ''}
      <div class="totals-total-row">
        <div class="totals-total-label">${escapeHtml(totalLabel)}</div>
        <div class="totals-total-value">${escapeHtml(formatCents(totalCents))}</div>
      </div>
    </div>
  </div>`;
}

function signatureBlockHTML(from: { name: string; contactEmail?: string; contactPhone?: string }): string {
  const contactParts: string[] = [];
  if (from.contactEmail) contactParts.push(from.contactEmail);
  if (from.contactPhone) contactParts.push(from.contactPhone);
  return `<div>
    <div class="sig-row">
      <div class="sig-col">
        <div class="sig-label">Accepted By</div>
        <div class="sig-line"></div>
      </div>
      <div class="sig-col">
        <div class="sig-label">Date</div>
        <div class="sig-line"></div>
      </div>
    </div>
    <div class="from-rule"></div>
    <div class="from-company">From ${escapeHtml(from.name)}</div>
    ${contactParts.length > 0 ? `<div class="from-contact">${escapeHtml(contactParts.join(' · '))}</div>` : ''}
  </div>`;
}

function dualSignatureBlockHTML(operator: { name: string }, customer: { name: string }): string {
  return `<div>
    <div class="sig-row">
      <div class="sig-col">
        <div class="sig-label">Operator</div>
        <div style="font-size: 11pt; font-weight: 700; color: ${INK}; margin-bottom: 18px;">${escapeHtml(operator.name)}</div>
        <div class="sig-line"></div>
        <div class="sig-label" style="margin-top: 6px; margin-bottom: 4px;">Signature</div>
        <div class="sig-line"></div>
        <div class="sig-label" style="margin-top: 6px; margin-bottom: 4px;">Date</div>
      </div>
      <div class="sig-col">
        <div class="sig-label">Customer</div>
        <div style="font-size: 11pt; font-weight: 700; color: ${INK}; margin-bottom: 18px;">${escapeHtml(customer.name)}</div>
        <div class="sig-line"></div>
        <div class="sig-label" style="margin-top: 6px; margin-bottom: 4px;">Signature</div>
        <div class="sig-line"></div>
        <div class="sig-label" style="margin-top: 6px; margin-bottom: 4px;">Date</div>
      </div>
    </div>
  </div>`;
}

function statusPillHTML(status: string): string {
  const cls = (status ?? 'draft').toLowerCase();
  return `<div class="status-row"><span class="status-pill ${escapeHtml(cls)}">${escapeHtml(status.toUpperCase())}</span></div>`;
}

function pageShellHTML(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  ${PRINT_BUTTON}
  ${body}
</body>
</html>`;
}

// =============================================================================
// Input types (match the v5 wrappers in pdf-v5.tsx)
// =============================================================================

interface V3LineItemLike {
  description: string;
  task?: string;
  sqft: number;
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
  count?: number;
  freq?: string;
}

export interface ProposalInputHTML {
  title?: string;
  proposalDate: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: { name: string; address?: string };
  building?: { name: string; address?: string; sqft?: number };
  lineItems: V3LineItemLike[];
  scopeLines?: string[];
  totalCents: number;
  subtotalCents?: number;
}

export interface InvoiceInputHTML {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  status: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  lineItems: V3LineItemLike[];
  subtotalCents: number;
  totalCents: number;
}

export interface ContractInputHTML {
  contractNumber: string;
  effectiveDate: string;
  endDate: string;
  termLength: string;
  preparedBy: {
    name: string;
    contactEmail?: string;
    contactPhone?: string;
    address?: string;
  };
  customer: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  scopeLines?: string[];
  totalCents: number;
  terms?: string[];
}

// =============================================================================
// Defaults
// =============================================================================

const DEFAULT_SCOPE_LINES = [
  'Janitorial service Mon / Wed / Fri evenings, 6:00 PM — 10:00 PM',
  'All labor, supplies, and equipment included',
  'Site walkthrough every 90 days with building contact',
  'Pricing valid for 30 days from proposal date',
  '30-day cancellation notice required',
  'Net 30 invoicing; ACH preferred',
];

const DEFAULT_INVOICE_TERMS = [
  'Payment is due by the due date above.',
  'A 1.5% per-month late fee applies to overdue balances.',
  'Please reference the invoice number on your payment.',
];

const DEFAULT_CONTRACT_TERMS = [
  'This agreement is effective from the start date above and continues for the term specified.',
  'Either party may cancel with 30 days written notice.',
  'Pricing is subject to change with 30 days written notice.',
  'Either party may request changes to scope; changes are reflected in a revised agreement.',
  'All work performed under this agreement is subject to the scope of services and pricing listed above.',
];

// =============================================================================
// Document renderers
// =============================================================================

export function renderProposalHTML(input: ProposalInputHTML): string {
  const body = `
    ${headerHTML(formatDate(input.proposalDate))}
    <h1 class="title">${escapeHtml(input.title ?? 'Cleaning Proposal')}</h1>
    <div class="title-rule"></div>
    ${input.customer?.name ? `<div class="customer-name">${escapeHtml(input.customer.name)}</div>` : ''}
    ${input.building?.address || input.customer?.address
      ? `<div class="site-address">${escapeHtml((input.building?.address ?? input.customer?.address) ?? '')}</div>`
      : ''}
    <div class="line-items">
      ${chipHTML('Line Items')}
      ${input.lineItems.map(lineItemRowHTML).join('')}
    </div>
    ${chipHTML('Scope of Work')}
    ${bulletListHTML(input.scopeLines ?? DEFAULT_SCOPE_LINES)}
    ${totalsCalloutHTML('Monthly Total', input.totalCents, input.subtotalCents)}
    ${signatureBlockHTML(input.preparedBy)}
    ${footerHTML(1, 1)}
  `;
  return pageShellHTML(`Cleaning Proposal — ${input.customer?.name ?? 'Bid'}`, body);
}

export function renderInvoiceHTML(input: InvoiceInputHTML): string {
  const body = `
    ${headerHTML(formatDate(input.invoiceDate))}
    <h1 class="title">Invoice</h1>
    <div class="title-rule"></div>
    <div class="two-col">
      <div class="col-left">
        <div class="meta-key">Bill To</div>
        ${input.customer?.name ? `<div class="customer-name">${escapeHtml(input.customer.name)}</div>` : ''}
        ${input.customer?.contactName ? `<div class="site-address">${escapeHtml(input.customer.contactName)}</div>` : ''}
        ${input.customer?.address ? `<div class="site-address">${escapeHtml(input.customer.address)}</div>` : ''}
        ${input.customer?.contactEmail ? `<div class="site-address">${escapeHtml(input.customer.contactEmail)}</div>` : ''}
        ${input.customer?.contactPhone ? `<div class="site-address">${escapeHtml(input.customer.contactPhone)}</div>` : ''}
      </div>
      <div class="col-right">
        ${statusPillHTML(input.status)}
        <div class="meta-key">Invoice #</div>
        <div class="meta-value">${escapeHtml(input.invoiceNumber)}</div>
        <div class="meta-key">Issued</div>
        <div class="meta-value">${escapeHtml(formatDate(input.invoiceDate))}</div>
        <div class="meta-key">Due</div>
        <div class="meta-value">${escapeHtml(formatDate(input.dueDate))}</div>
      </div>
    </div>
    <div class="line-items">
      ${chipHTML('Line Items')}
      ${input.lineItems.map(lineItemRowHTML).join('')}
    </div>
    ${chipHTML('Payment Terms')}
    ${bulletListHTML(DEFAULT_INVOICE_TERMS)}
    ${totalsCalloutHTML('Total Due', input.totalCents, input.subtotalCents)}
    <div class="from-rule"></div>
    <div class="from-company">From ${escapeHtml(input.preparedBy.name)}</div>
    ${input.preparedBy.contactEmail || input.preparedBy.contactPhone
      ? `<div class="from-contact">${escapeHtml([input.preparedBy.contactEmail, input.preparedBy.contactPhone].filter(Boolean).join(' · '))}</div>`
      : ''}
    ${footerHTML(1, 1)}
  `;
  return pageShellHTML(`Invoice ${input.invoiceNumber}`, body);
}

export function renderContractHTML(input: ContractInputHTML): string {
  const body = `
    ${headerHTML(formatDate(input.effectiveDate))}
    <h1 class="title">Service Agreement</h1>
    <div class="title-rule"></div>
    <div class="site-address">Contract #${escapeHtml(input.contractNumber)} · ${escapeHtml(input.termLength)}</div>
    <div class="parties-row">
      <div class="party-block">
        <div class="party-header">Operator</div>
        <div class="party-name-large">${escapeHtml(input.preparedBy.name)}</div>
        ${input.preparedBy.address ? `<div class="party-detail">${escapeHtml(input.preparedBy.address)}</div>` : ''}
        ${input.preparedBy.contactEmail ? `<div class="party-detail">${escapeHtml(input.preparedBy.contactEmail)}</div>` : ''}
        ${input.preparedBy.contactPhone ? `<div class="party-detail">${escapeHtml(input.preparedBy.contactPhone)}</div>` : ''}
      </div>
      <div class="party-block">
        <div class="party-header">Customer</div>
        <div class="party-name-large">${escapeHtml(input.customer.name)}</div>
        ${input.customer.contactName ? `<div class="party-detail">${escapeHtml(input.customer.contactName)}</div>` : ''}
        ${input.customer.address ? `<div class="party-detail">${escapeHtml(input.customer.address)}</div>` : ''}
        ${input.customer.contactEmail ? `<div class="party-detail">${escapeHtml(input.customer.contactEmail)}</div>` : ''}
        ${input.customer.contactPhone ? `<div class="party-detail">${escapeHtml(input.customer.contactPhone)}</div>` : ''}
      </div>
    </div>
    <div class="meta-table">
      <div class="meta-col">
        <div class="party-header">Effective Date</div>
        <div class="party-name-large">${escapeHtml(formatDate(input.effectiveDate))}</div>
      </div>
      <div class="meta-col">
        <div class="party-header">End Date</div>
        <div class="party-name-large">${escapeHtml(formatDate(input.endDate))}</div>
      </div>
      <div class="meta-col">
        <div class="party-header">Monthly Total</div>
        <div class="party-name-large">${escapeHtml(formatCents(input.totalCents))}</div>
      </div>
    </div>
    ${chipHTML('Scope of Services')}
    ${bulletListHTML(input.scopeLines ?? DEFAULT_SCOPE_LINES)}
    ${chipHTML('Terms & Conditions')}
    ${bulletListHTML(input.terms ?? DEFAULT_CONTRACT_TERMS)}
    ${dualSignatureBlockHTML({ name: input.preparedBy.name }, { name: input.customer.name })}
    ${footerHTML(1, 1)}
  `;
  return pageShellHTML(`Service Agreement — ${input.customer.name}`, body);
}

// =============================================================================
// V3-input wrappers (drop-in for `renderBidProposal` / `renderInvoice` from
// `pdf.ts` — same shape the call sites pass). Accepts the v3 input shape
// (BidProposalInput / InvoicePdfInput) and converts to the HTML input shape.
// =============================================================================

export interface BidProposalHTMLInput {
  title?: string;
  coverSubtitle?: string | null;
  proposalDate: string;
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  building?: {
    name?: string;
    address?: string;
    sqft?: number;
    numRooms?: number;
    segment?: 'commercial' | 'residential';
  };
  profile?: {
    name: string;
    wagePerHourCents: number;
    overheadPct: number;
    profitPct: number;
    consumablesPerSqftCents: number;
  };
  lineItems: V3LineItemLike[];
  visitsPerMonth?: number;
  scopeLines?: string[];
  subtotals?: {
    laborCents: number;
    consumablesCents: number;
    overheadCents: number;
    profitCents: number;
    perVisitCents: number;
    monthlyCents: number;
  };
  taxCents?: number;
  taxRateBps?: number;
  totalCents?: number;
}

export function renderBidProposalHTMLFromV3(input: BidProposalHTMLInput): string {
  const monthlyCents =
    input.totalCents
    ?? input.subtotals?.monthlyCents
    ?? input.lineItems.reduce((s, li) => s + li.totalCents, 0);
  const subtotalCents = input.taxCents && input.taxCents > 0
    ? monthlyCents - input.taxCents
    : monthlyCents;
  return renderProposalHTML({
    title: input.title ?? 'Cleaning Proposal',
    proposalDate: input.proposalDate,
    preparedBy: input.preparedBy,
    customer: input.customer,
    building: input.building
      ? { name: input.building.name ?? '', address: input.building.address, sqft: input.building.sqft }
      : undefined,
    lineItems: input.lineItems,
    scopeLines: input.scopeLines,
    totalCents: monthlyCents,
    subtotalCents: subtotalCents !== monthlyCents ? subtotalCents : undefined,
  });
}

export interface InvoiceHTMLInput {
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
  preparedBy: { name: string; contactEmail?: string; contactPhone?: string };
  customer: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  lineItems: Array<{
    description: string;
    qtyX100: number;
    rateCents: number;
    totalCents: number;
    sortOrder?: number;
  }>;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  notes?: string | null;
  paymentTerms?: string[];
}

export function renderInvoiceHTMLFromV3(input: InvoiceHTMLInput): string {
  return renderInvoiceHTML({
    invoiceNumber: input.invoiceNumber,
    invoiceDate: input.invoiceDate,
    dueDate: input.dueDate ?? new Date().toISOString(),
    status: input.status,
    preparedBy: input.preparedBy,
    customer: input.customer,
    // v3 invoice line items have qtyX100 / rateCents; the v5
    // line-item renderer wants hoursX100 / rateCentsPerHour.
    // For invoices qtyX100 = hoursX100 (the v3 "qty" field is
    // 1.00 hours = 100). The description, total, and rate are
    // 1:1.
    lineItems: input.lineItems.map((li) => ({
      description: li.description,
      sqft: 0,
      hoursX100: li.qtyX100,
      rateCentsPerHour: li.rateCents,
      totalCents: li.totalCents,
      freq: '',
    })),
    subtotalCents: input.subtotalCents,
    totalCents: input.totalCents,
  });
}
