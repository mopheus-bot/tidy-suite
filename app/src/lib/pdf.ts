/**
 * Tidy — branded PDF proposal renderer.
 *
 * Pure function: takes a BidProposalInput, returns a Uint8Array (the PDF
 * binary). No I/O. The caller (the bid route) saves the bytes to R2 and
 * either streams them down via the Worker or sends them on for email.
 *
 * Why pdf-lib (not @react-pdf/renderer):
 *   - @react-pdf/renderer requires bundling React into the Worker, which
 *     doubles the bundle size and adds startup cost. Overkill for a single
 *     proposal template.
 *   - pdf-lib is pure JS, no Node polyfills, runs natively in Workers,
 *     gives us the primitives we need (text, rectangles, lines, custom fonts).
 *   - When we need React-style declarative layout in v2+ (e.g. multiple
 *     proposal templates with branching layouts), revisit. For v1 the
 *     imperative API is faster to ship and easier to reason about.
 *
 * Layout (US Letter, 612 × 792 pt):
 *   Page 1 — Cover. Big "Proposal" headline, bid title, customer + building,
 *            prepared-by, date, page break.
 *   Page 2+ — Summary (sqft, hours, profile used), then a line-items table,
 *             then totals, then terms.
 *   Multi-page tables are handled by tracking cursorY and breaking to a new
 *   page when needed.
 *
 * Brand: deep ink (#0E0B08) + cream (#F5EFE6) + primary purple (#663399) +
 *        amber (#D4A055). v0.8 (2026-08-07): swapped terracotta for
 *        RebeccaPurple. Customer-facing deliverable, kept in lockstep with
 *        the /app brand.
 */

import { PDFDocument, PDFFont, RotationTypes, StandardFonts, rgb, PDFPage } from 'pdf-lib';

// Brand palette (RGB 0-1, matching the CSS in src/lib/page.ts).
const INK = rgb(0.055, 0.043, 0.031);
const INK_2 = rgb(0.102, 0.078, 0.063);
const PAPER_2 = rgb(0.831, 0.792, 0.729);
const PAPER_3 = rgb(0.545, 0.494, 0.439);
// Primary brand color — was terracotta (#E07856) until v0.8. Renamed to
// PRIMARY to match the v0.8 /app palette. pdf-lib needs RGB in 0–1 range.
// #663399 → (102/255, 51/255, 153/255) = (0.400, 0.200, 0.600).
const PRIMARY = rgb(0.400, 0.200, 0.600);
// Backwards-compatible alias. Callers using TERRA get the new purple.
const TERRA = PRIMARY;
const AMBER = rgb(0.831, 0.627, 0.333);
const RULE = rgb(0.85, 0.82, 0.78);

export interface BidProposalInput {
  /** Bid title. */
  title: string;
  /** Optional subtitle, shown under the title on the cover page. */
  coverSubtitle?: string | null;
  /** ISO date (e.g. new Date().toISOString()). */
  proposalDate: string;
  /** Operator org that prepared the proposal. */
  preparedBy: {
    name: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  /** The customer being proposed to. Optional (a bid can be unbranded). */
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  /** The building being proposed on. Optional. */
  building?: {
    name: string;
    address?: string;
    sqft?: number;
    numRooms?: number;
    segment?: 'commercial' | 'residential';
  };
  /** Profile used (for the summary block). */
  profile: {
    name: string;
    wagePerHourCents: number;
    overheadPct: number;
    profitPct: number;
    consumablesPerSqftCents: number;
  };
  /** Bid line items. */
  lineItems: Array<{
    description: string;
    task: string;
    sqft: number;
    hoursX100: number;
    rateCentsPerHour: number;
    totalCents: number;
  }>;
  /** Calculated subtotals. */
  subtotals: {
    laborCents: number;
    consumablesCents: number;
    overheadCents: number;
    profitCents: number;
    perVisitCents: number;
    monthlyCents: number;
  };
  /** Visits per month (1 = one-time). */
  visitsPerMonth: number;
  /** Optional override for the validity period (default 30 days). */
  validDays?: number;
  /** Optional terms block. Defaults to a standard short-terms set. */
  terms?: string[];
}

// =============================================================================
// Page geometry
// =============================================================================

const PAGE_WIDTH = 612; // US Letter
const PAGE_HEIGHT = 792;
const MARGIN_X = 56; // 0.78"
const MARGIN_TOP = 64;
const MARGIN_BOTTOM = 56;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
const LINE_HEIGHT = 14;

// =============================================================================
// Format helpers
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

function formatDatePlusDays(iso: string, days: number): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// =============================================================================
// Low-level text drawing helpers (track cursorY, return new cursorY)
// =============================================================================

interface DrawCtx {
  doc: PDFDocument;
  page: PDFPage;
  font: PDFFont;
  fontBold: PDFFont;
  fontMono: PDFFont;
  y: number;
  /** Reset on each new page. */
  pageNumber: number;
}

function newPage(doc: PDFDocument): PDFPage {
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  // Cream page background (default white — we draw a soft cream rect on top).
  page.drawRectangle({
    x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT,
    color: rgb(0.992, 0.984, 0.961), // #FDFBF6 (paper)
  });
  return page;
}

function ensureSpace(ctx: DrawCtx, needed: number): void {
  if (ctx.y - needed < MARGIN_BOTTOM) {
    drawFooter(ctx);
    ctx.page = newPage(ctx.doc);
    ctx.y = PAGE_HEIGHT - MARGIN_TOP;
    ctx.pageNumber += 1;
  }
}

function drawText(
  ctx: DrawCtx,
  text: string,
  opts: {
    x?: number;
    size?: number;
    font?: PDFFont;
    color?: ReturnType<typeof rgb>;
    indent?: number;
    rightAlign?: boolean;
  } = {}
): void {
  const font = opts.font ?? ctx.font;
  const size = opts.size ?? 10;
  const color = opts.color ?? INK;
  // Right-align: handled per-line below; the option still drives whether
  // the line is right-aligned.
  void opts.rightAlign;

  // Width of available text region.
  const available = CONTENT_WIDTH - (opts.indent ?? 0);
  // Word wrap if needed.
  const lines = wrapText(text, font, size, available);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineWidth = font.widthOfTextAtSize(line, size);
    const lx = opts.rightAlign ? PAGE_WIDTH - MARGIN_X - lineWidth : (opts.x ?? MARGIN_X) + (opts.indent ?? 0);
    ensureSpace(ctx, size + 2);
    ctx.page.drawText(line, { x: lx, y: ctx.y - size, size, font, color });
    ctx.y -= LINE_HEIGHT;
  }
}

function drawHRule(ctx: DrawCtx, color = RULE): void {
  ensureSpace(ctx, 8);
  ctx.page.drawLine({
    start: { x: MARGIN_X, y: ctx.y },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y },
    thickness: 0.5,
    color,
  });
  ctx.y -= 8;
}

function drawSpacer(ctx: DrawCtx, h: number): void {
  ctx.y -= h;
}

function drawFooter(ctx: DrawCtx): void {
  const footerY = MARGIN_BOTTOM - 18;
  ctx.page.drawText('Tidy', {
    x: MARGIN_X, y: footerY, size: 8, font: ctx.fontBold, color: TERRA,
  });
  ctx.page.drawText(`Page ${ctx.pageNumber}`, {
    x: PAGE_WIDTH - MARGIN_X - 50, y: footerY, size: 8, font: ctx.font, color: PAPER_3,
  });
  ctx.page.drawLine({
    start: { x: MARGIN_X, y: footerY + 8 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: footerY + 8 },
    thickness: 0.5,
    color: RULE,
  });
}

/** Word-wrap a string into lines that fit in the given width. */
function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  if (text.length === 0) return [''];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // If a single word is wider than the line, hard-break it.
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        let piece = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(piece + ch, size) > maxWidth && piece) {
            lines.push(piece);
            piece = ch;
          } else {
            piece += ch;
          }
        }
        current = piece;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length === 0 ? [''] : lines;
}

// =============================================================================
// Section helpers
// =============================================================================

function drawEyebrow(ctx: DrawCtx, text: string): void {
  drawText(ctx, text.toUpperCase(), { size: 8, font: ctx.fontBold, color: AMBER });
  ctx.y -= 2;
}

function drawH1(ctx: DrawCtx, text: string): void {
  drawText(ctx, text, { size: 28, font: ctx.fontBold, color: INK });
  ctx.y -= 6;
}

function drawH2(ctx: DrawCtx, text: string): void {
  ensureSpace(ctx, 24);
  drawText(ctx, text, { size: 14, font: ctx.fontBold, color: INK });
  ctx.y -= 4;
}

function drawKeyValue(ctx: DrawCtx, key: string, value: string): void {
  ensureSpace(ctx, 14);
  // Two-column layout: key on left (uppercase mono-ish), value on right.
  drawText(ctx, key.toUpperCase(), { size: 8, font: ctx.fontBold, color: PAPER_3 });
  ctx.y += LINE_HEIGHT - 8; // undo the line-height drawText added
  drawText(ctx, value, { size: 11, font: ctx.font, color: INK });
  ctx.y -= 2;
}

// =============================================================================
// Main render
// =============================================================================

export async function renderBidProposal(input: BidProposalInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Proposal — ${input.title}`);
  doc.setAuthor(input.preparedBy.name);
  doc.setProducer('Tidy');
  doc.setCreator('Tidy');
  doc.setCreationDate(new Date(input.proposalDate));

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  // Courier is monospace; for tables.
  const fontMono = await doc.embedFont(StandardFonts.Courier);

  const page = newPage(doc);
  const ctx: DrawCtx = {
    doc, page, font, fontBold, fontMono,
    y: PAGE_HEIGHT - MARGIN_TOP,
    pageNumber: 1,
  };

  // -------------------------------------------------------------------------
  // Cover page
  // -------------------------------------------------------------------------
  // Top accent: a thin terracotta rule.
  page.drawRectangle({
    x: 0, y: PAGE_HEIGHT - 6, width: PAGE_WIDTH, height: 6,
    color: TERRA,
  });

  drawSpacer(ctx, 80);
  drawEyebrow(ctx, 'Proposal');
  drawH1(ctx, input.title);
  if (input.coverSubtitle && input.coverSubtitle.trim().length > 0) {
    drawSpacer(ctx, 4);
    drawText(ctx, input.coverSubtitle, { size: 14, color: TERRA, font: ctx.font });
  }
  drawSpacer(ctx, 8);
  drawText(ctx, formatDate(input.proposalDate), { size: 13, color: PAPER_3, font: ctx.font });
  drawSpacer(ctx, 40);

  // Prepared for / prepared by (two columns).
  const labelOpts = { size: 8, font: ctx.fontBold, color: PAPER_3 } as const;
  drawText(ctx, 'PREPARED FOR', labelOpts);
  ctx.y -= 2;
  if (input.customer) {
    drawText(ctx, input.customer.name, { size: 16, font: ctx.fontBold, color: INK });
    if (input.customer.contactName) {
      drawText(ctx, input.customer.contactName, { size: 11, color: INK_2 });
    }
    if (input.customer.address) {
      drawText(ctx, input.customer.address, { size: 11, color: PAPER_3 });
    }
  } else {
    drawText(ctx, '—', { size: 16, color: PAPER_3 });
  }

  drawSpacer(ctx, 32);

  drawText(ctx, 'PREPARED BY', labelOpts);
  ctx.y -= 2;
  drawText(ctx, input.preparedBy.name, { size: 16, font: ctx.fontBold, color: INK });
  if (input.preparedBy.contactEmail) {
    drawText(ctx, input.preparedBy.contactEmail, { size: 11, color: INK_2 });
  }
  if (input.preparedBy.contactPhone) {
    drawText(ctx, input.preparedBy.contactPhone, { size: 11, color: INK_2 });
  }

  // Building card.
  if (input.building) {
    drawSpacer(ctx, 40);
    drawText(ctx, 'SITE', labelOpts);
    ctx.y -= 2;
    drawText(ctx, input.building.name, { size: 14, font: ctx.fontBold, color: INK });
    if (input.building.address) {
      drawText(ctx, input.building.address, { size: 11, color: INK_2 });
    }
    const meta: string[] = [];
    if (input.building.segment) meta.push(input.building.segment);
    if (input.building.sqft) meta.push(`${input.building.sqft.toLocaleString('en-US')} sqft`);
    if (input.building.numRooms) meta.push(`${input.building.numRooms} rooms`);
    if (meta.length > 0) {
      drawText(ctx, meta.join(' · '), { size: 10, color: PAPER_3, font: ctx.font });
    }
  }

  drawFooter(ctx);
  ctx.page = newPage(doc);
  ctx.y = PAGE_HEIGHT - MARGIN_TOP;
  ctx.pageNumber = 2;

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  drawEyebrow(ctx, 'Summary');
  drawH1(ctx, 'Pricing at a glance');
  drawSpacer(ctx, 4);
  drawText(ctx, `Profile: ${input.profile.name}`, { size: 11, color: INK_2 });
  drawSpacer(ctx, 16);
  drawHRule(ctx);
  drawSpacer(ctx, 8);

  // Two columns of key facts.
  const totalSqft = input.lineItems.reduce((s, li) => s + li.sqft, 0);
  const totalHoursX100 = input.lineItems.reduce((s, li) => s + li.hoursX100, 0);
  const totalHours = totalHoursX100 / 100;
  const lineItemCount = input.lineItems.length;

  drawKeyValue(ctx, 'Total sqft', `${totalSqft.toLocaleString('en-US')} sqft`);
  drawKeyValue(ctx, 'Total hours/visit', `${totalHours.toFixed(2)} hours`);
  drawKeyValue(ctx, 'Line items', `${lineItemCount}`);
  drawKeyValue(ctx, 'Profile wage', `${formatCents(input.profile.wagePerHourCents)}/hour`);
  drawKeyValue(ctx, 'Overhead', `${input.profile.overheadPct}%`);
  drawKeyValue(ctx, 'Profit', `${input.profile.profitPct}%`);
  if (input.visitsPerMonth > 1) {
    drawKeyValue(ctx, 'Visits per month', `${input.visitsPerMonth}`);
  }

  // -------------------------------------------------------------------------
  // Line items table
  // -------------------------------------------------------------------------
  drawSpacer(ctx, 16);
  drawH2(ctx, 'Line items');
  drawSpacer(ctx, 4);

  // Column layout (all within MARGIN_X bounds):
  //   Description: 0 .. 200
  //   Sqft:        200 .. 270
  //   Hours:       270 .. 330
  //   Rate:        330 .. 400
  //   Total:       400 .. (right margin)
  const COL_DESC = 0;
  const COL_SQFT = 220;
  const COL_HOURS = 280;
  const COL_RATE = 340;

  // Header row.
  const drawTableHeader = () => {
    ensureSpace(ctx, 24);
    const yHeader = ctx.y;
    ctx.page.drawText('Description', { x: MARGIN_X + COL_DESC, y: yHeader - 8, size: 8, font: ctx.fontBold, color: PAPER_3 });
    ctx.page.drawText('Sqft', { x: MARGIN_X + COL_SQFT, y: yHeader - 8, size: 8, font: ctx.fontBold, color: PAPER_3 });
    ctx.page.drawText('Hours', { x: MARGIN_X + COL_HOURS, y: yHeader - 8, size: 8, font: ctx.fontBold, color: PAPER_3 });
    ctx.page.drawText('Rate', { x: MARGIN_X + COL_RATE, y: yHeader - 8, size: 8, font: ctx.fontBold, color: PAPER_3 });
    drawTextRight(ctx, 'Total', { size: 8, font: ctx.fontBold, color: PAPER_3 });
    // Underline.
    ctx.page.drawLine({
      start: { x: MARGIN_X, y: ctx.y - 2 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y - 2 },
      thickness: 0.7,
      color: PAPER_2,
    });
    ctx.y -= 6;
  };
  drawTableHeader();

  for (const li of input.lineItems) {
    ensureSpace(ctx, 24);
    const yLine = ctx.y;
    const descLines = wrapText(li.description, ctx.font, 10, COL_SQFT - COL_DESC - 8);
    for (let i = 0; i < descLines.length; i++) {
      const lineY = yLine - 10 - i * LINE_HEIGHT;
      ctx.page.drawText(descLines[i]!, { x: MARGIN_X + COL_DESC, y: lineY, size: 10, font: ctx.font, color: INK });
    }
    // Numeric columns only show on the first line of the description.
    if (descLines.length > 0) {
      ctx.page.drawText(li.sqft.toLocaleString('en-US'), { x: MARGIN_X + COL_SQFT, y: yLine - 10, size: 10, font: ctx.fontMono, color: INK_2 });
      ctx.page.drawText(formatHoursX100(li.hoursX100), { x: MARGIN_X + COL_HOURS, y: yLine - 10, size: 10, font: ctx.fontMono, color: INK_2 });
      ctx.page.drawText(formatCents(li.rateCentsPerHour), { x: MARGIN_X + COL_RATE, y: yLine - 10, size: 10, font: ctx.fontMono, color: INK_2 });
      drawTextRightOnY(ctx, yLine - 10, formatCents(li.totalCents), { size: 10, font: ctx.fontMono, color: INK });
    }
    ctx.y -= Math.max(descLines.length * LINE_HEIGHT, LINE_HEIGHT) + 4;
  }
  // Underline below table.
  ensureSpace(ctx, 8);
  ctx.page.drawLine({
    start: { x: MARGIN_X, y: ctx.y + 2 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y + 2 },
    thickness: 0.5,
    color: RULE,
  });
  ctx.y -= 4;

  // -------------------------------------------------------------------------
  // Totals block (right-aligned)
  // -------------------------------------------------------------------------
  drawSpacer(ctx, 12);
  drawH2(ctx, 'Totals');
  drawSpacer(ctx, 4);
  drawTotalRow(ctx, 'Labor', input.subtotals.laborCents);
  drawTotalRow(ctx, 'Consumables', input.subtotals.consumablesCents);
  drawTotalRow(ctx, 'Overhead', input.subtotals.overheadCents);
  drawTotalRow(ctx, 'Profit', input.subtotals.profitCents);
  // Spacer.
  ctx.y -= 4;
  // Per-visit total (large).
  ensureSpace(ctx, 24);
  ctx.page.drawLine({
    start: { x: MARGIN_X, y: ctx.y + 2 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y + 2 },
    thickness: 0.7,
    color: PAPER_2,
  });
  ctx.y -= 6;
  drawTotalRow(ctx, 'Per visit', input.subtotals.perVisitCents, { size: 13, bold: true, color: TERRA });
  if (input.visitsPerMonth > 1) {
    drawSpacer(ctx, 4);
    drawTotalRow(ctx, `Monthly (${input.visitsPerMonth} visits/mo)`, input.subtotals.monthlyCents, { size: 13, bold: true, color: INK });
  }

  // -------------------------------------------------------------------------
  // Terms
  // -------------------------------------------------------------------------
  drawSpacer(ctx, 24);
  drawH2(ctx, 'Terms');
  drawSpacer(ctx, 4);
  const validDays = input.validDays ?? 30;
  const terms = input.terms ?? [
    `This proposal is valid for ${validDays} days from the proposal date.`,
    'Pricing assumes the scope of work described above. Changes to scope, frequency, or surfaces will be reflected in a revised proposal.',
    'Invoices are due net 30 from the invoice date unless otherwise agreed in writing.',
    'Either party may cancel with 30 days written notice.',
    'Insurance certificates, references, and a sample contract are available on request.',
  ];
  for (const term of terms) {
    drawText(ctx, '• ' + term, { size: 9, color: INK_2 });
    ctx.y -= 2;
  }

  // -------------------------------------------------------------------------
  // Footer
  // -------------------------------------------------------------------------
  ensureSpace(ctx, 32);
  ctx.y -= 24;
  drawHRule(ctx);
  drawText(ctx, 'Thank you for the opportunity to bid on this work.', { size: 10, color: INK_2, font: ctx.font });
  drawText(ctx, `Valid through ${formatDatePlusDays(input.proposalDate, validDays)}.`, { size: 9, color: PAPER_3 });

  // Draw footer on the last page too.
  drawFooter(ctx);

  return await doc.save();
}

// =============================================================================
// Small helpers for right-aligned amounts on a specific y
// =============================================================================

function drawTextRight(ctx: DrawCtx, text: string, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb> } = {}): void {
  const font = opts.font ?? ctx.font;
  const size = opts.size ?? 10;
  const color = opts.color ?? INK;
  const w = font.widthOfTextAtSize(text, size);
  ctx.page.drawText(text, { x: PAGE_WIDTH - MARGIN_X - w, y: ctx.y - size, size, font, color });
  ctx.y -= LINE_HEIGHT;
}

function drawTextRightOnY(ctx: DrawCtx, y: number, text: string, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb> } = {}): void {
  const font = opts.font ?? ctx.font;
  const size = opts.size ?? 10;
  const color = opts.color ?? INK;
  const w = font.widthOfTextAtSize(text, size);
  ctx.page.drawText(text, { x: PAGE_WIDTH - MARGIN_X - w, y, size, font, color });
}

function drawTotalRow(
  ctx: DrawCtx,
  label: string,
  cents: number,
  opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb> } = {}
): void {
  ensureSpace(ctx, 16);
  const size = opts.size ?? 11;
  const font = opts.bold ? ctx.fontBold : ctx.font;
  const labelColor = opts.color ?? INK_2;
  const amountColor = opts.color ?? INK;
  // Label left, amount right.
  ctx.page.drawText(label, { x: MARGIN_X + 240, y: ctx.y - size, size, font, color: labelColor });
  const w = font.widthOfTextAtSize(formatCents(cents), size);
  ctx.page.drawText(formatCents(cents), {
    x: PAGE_WIDTH - MARGIN_X - w, y: ctx.y - size, size, font, color: amountColor,
  });
  ctx.y -= LINE_HEIGHT + 2;
}

// Module-level holder removed — drawTextRightOnY now takes ctx explicitly.

// =============================================================================
// Invoice renderer (week 9)
// =============================================================================
// A leaner layout than the proposal — no "what we'd do" copy, just the
// bill. Same brand palette and monogram, with a "PAID" stamp drawn over
// the cover when the invoice is already settled. The customer gets this
// document via /api/invoices/:id/pdf; the operator previews it the same way.

export interface InvoiceLineItem {
  description: string;
  qtyX100: number; // 1.00 hours = 100
  rateCents: number;
  totalCents: number;
  sortOrder?: number;
}

export interface InvoicePdfInput {
  invoiceNumber: string;
  /** ISO date string. */
  invoiceDate: string;
  /** ISO date string. Null when no due date set. */
  dueDate: string | null;
  status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void';
  /** Operator org that issued the invoice. */
  preparedBy: {
    name: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  /** Bill-to. */
  customer: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  lineItems: InvoiceLineItem[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  /** Optional note shown at the bottom of the line-items table. */
  notes?: string | null;
  /** Optional override for the payment-terms block. */
  paymentTerms?: string[];
}

const DEFAULT_INVOICE_TERMS = [
  'Payment is due by the due date above.',
  'A 1.5% per-month late fee applies to overdue balances.',
  'Please reference the invoice number on your payment.',
];

export async function renderInvoice(input: InvoicePdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const helvOblique = await doc.embedFont(StandardFonts.HelveticaOblique);

  // One page is enough for most invoices. v1 doesn't paginate line
  // items; an invoice with 200+ line items is a v2 problem.
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const ctx: DrawCtx = {
    doc, page, font: helv, fontBold: helvBold, fontMono: helv,
    y: PAGE_HEIGHT - MARGIN_TOP,
    pageNumber: 1,
  };

  // --- Top header band: small monogram + brand wordmark + "INVOICE" label.
  ctx.page.drawRectangle({
    x: 0, y: PAGE_HEIGHT - 4, width: PAGE_WIDTH, height: 4, color: PRIMARY,
  });
  // Monogram (cream T on purple).
  const monoW = 28;
  ctx.page.drawRectangle({
    x: MARGIN_X, y: PAGE_HEIGHT - 44, width: monoW, height: monoW, color: PRIMARY,
  });
  ctx.page.drawText('T', {
    x: MARGIN_X + 9, y: PAGE_HEIGHT - 38, size: 18, font: helvBold, color: PAPER_2,
  });
  ctx.page.drawText('Tidy', {
    x: MARGIN_X + monoW + 8, y: PAGE_HEIGHT - 34, size: 14, font: helvBold, color: INK,
  });
  // Big "INVOICE" label, right-aligned.
  const invLabel = 'INVOICE';
  const invSize = 28;
  const invW = helvBold.widthOfTextAtSize(invLabel, invSize);
  ctx.page.drawText(invLabel, {
    x: PAGE_WIDTH - MARGIN_X - invW, y: PAGE_HEIGHT - 40,
    size: invSize, font: helvBold, color: PRIMARY,
  });

  // --- Issued-to / dates block.
  ctx.y = PAGE_HEIGHT - 80;
  drawInvKeyValue(ctx, 'Invoice #', input.invoiceNumber);
  drawInvKeyValue(ctx, 'Issued', formatShortDate(input.invoiceDate));
  if (input.dueDate) {
    drawInvKeyValue(ctx, 'Due', formatShortDate(input.dueDate));
  }
  drawInvKeyValue(ctx, 'Status', input.status.toUpperCase(), {
    color: input.status === 'paid' ? PRIMARY : input.status === 'overdue' ? rgb(0.78, 0.35, 0.24) : PAPER_2,
  });

  ctx.y -= 8;
  // --- Bill-to block.
  ctx.page.drawText('BILL TO', {
    x: MARGIN_X, y: ctx.y - 10, size: 8, font: helvBold, color: PRIMARY,
  });
  ctx.y -= 18;
  ctx.page.drawText(input.customer.name, { x: MARGIN_X, y: ctx.y, size: 13, font: helvBold, color: INK });
  ctx.y -= LINE_HEIGHT;
  if (input.customer.contactName) {
    ctx.page.drawText(input.customer.contactName, { x: MARGIN_X, y: ctx.y, size: 10, font: helv, color: INK_2 });
    ctx.y -= LINE_HEIGHT;
  }
  if (input.customer.address) {
    drawText(ctx, input.customer.address, { size: 10, color: INK_2 });
  }
  if (input.customer.contactEmail) {
    ctx.page.drawText(input.customer.contactEmail, { x: MARGIN_X, y: ctx.y, size: 10, font: helv, color: INK_2 });
    ctx.y -= LINE_HEIGHT;
  }
  if (input.customer.contactPhone) {
    ctx.page.drawText(input.customer.contactPhone, { x: MARGIN_X, y: ctx.y, size: 10, font: helv, color: INK_2 });
    ctx.y -= LINE_HEIGHT;
  }
  ctx.y -= 12;

  // --- Line items table.
  drawInvTableHeader(ctx, [
    { label: 'Description', width: 296, align: 'left' },
    { label: 'Qty', width: 60, align: 'right' },
    { label: 'Rate', width: 90, align: 'right' },
    { label: 'Total', width: 90, align: 'right' },
  ]);

  // Sort line items.
  const sortedItems = [...input.lineItems].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (const li of sortedItems) {
    ensureSpace(ctx, LINE_HEIGHT + 2);
    drawInvTableRow(ctx, [
      { text: li.description, width: 296, align: 'left' },
      { text: formatQty(li.qtyX100), width: 60, align: 'right' },
      { text: formatCents(li.rateCents), width: 90, align: 'right' },
      { text: formatCents(li.totalCents), width: 90, align: 'right' },
    ]);
  }
  ctx.y -= 6;

  // --- Totals block.
  const totalsX = PAGE_WIDTH - MARGIN_X - 240;
  ctx.y -= 6;
  // Subtotal
  ctx.page.drawText('Subtotal', { x: totalsX, y: ctx.y, size: 11, font: helv, color: INK_2 });
  const subW = helv.widthOfTextAtSize(formatCents(input.subtotalCents), 11);
  ctx.page.drawText(formatCents(input.subtotalCents), {
    x: PAGE_WIDTH - MARGIN_X - subW, y: ctx.y, size: 11, font: helv, color: INK,
  });
  ctx.y -= LINE_HEIGHT;
  // Tax (only if non-zero)
  if (input.taxCents !== 0) {
    ctx.page.drawText('Tax', { x: totalsX, y: ctx.y, size: 11, font: helv, color: INK_2 });
    const taxW = helv.widthOfTextAtSize(formatCents(input.taxCents), 11);
    ctx.page.drawText(formatCents(input.taxCents), {
      x: PAGE_WIDTH - MARGIN_X - taxW, y: ctx.y, size: 11, font: helv, color: INK,
    });
    ctx.y -= LINE_HEIGHT;
  }
  // Total (with rule above)
  ctx.page.drawLine({
    start: { x: totalsX, y: ctx.y + 6 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y + 6 },
    thickness: 0.7, color: PAPER_2,
  });
  ctx.y -= 4;
  ctx.page.drawText('Total', { x: totalsX, y: ctx.y - 4, size: 14, font: helvBold, color: INK });
  const totW = helvBold.widthOfTextAtSize(formatCents(input.totalCents), 14);
  ctx.page.drawText(formatCents(input.totalCents), {
    x: PAGE_WIDTH - MARGIN_X - totW, y: ctx.y - 4, size: 14, font: helvBold, color: PRIMARY,
  });
  ctx.y -= 24;

  // --- Notes.
  if (input.notes) {
    ensureSpace(ctx, 24);
    ctx.page.drawText('NOTES', { x: MARGIN_X, y: ctx.y, size: 8, font: helvBold, color: PRIMARY });
    ctx.y -= 12;
    drawText(ctx, input.notes, { size: 10, font: helvOblique, color: INK_2 });
    ctx.y -= 12;
  }

  // --- Payment terms.
  ensureSpace(ctx, 60);
  ctx.page.drawText('PAYMENT TERMS', { x: MARGIN_X, y: ctx.y, size: 8, font: helvBold, color: PRIMARY });
  ctx.y -= 12;
  const terms = input.paymentTerms ?? DEFAULT_INVOICE_TERMS;
  for (const line of terms) {
    ensureSpace(ctx, LINE_HEIGHT);
    ctx.page.drawText('• ' + line, { x: MARGIN_X, y: ctx.y, size: 10, font: helv, color: INK_2 });
    ctx.y -= LINE_HEIGHT;
  }

  // --- Footer: thank-you + paid-by date.
  ctx.y = MARGIN_BOTTOM + 28;
  ctx.page.drawLine({
    start: { x: MARGIN_X, y: ctx.y + 12 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ctx.y + 12 },
    thickness: 0.5, color: PAPER_3,
  });
  ctx.page.drawText('Thank you for your business.', {
    x: MARGIN_X, y: ctx.y, size: 10, font: helvOblique, color: PAPER_3,
  });
  const footerRight = `${input.preparedBy.name} · tidy.tidyhq.app`;
  const frW = helv.widthOfTextAtSize(footerRight, 9);
  ctx.page.drawText(footerRight, {
    x: PAGE_WIDTH - MARGIN_X - frW, y: ctx.y, size: 9, font: helv, color: PAPER_3,
  });

  // --- PAID stamp (top-right corner, rotated -12°, semi-transparent primary).
  if (input.status === 'paid') {
    const stampText = 'PAID';
    const stampSize = 64;
    const stampW = helvBold.widthOfTextAtSize(stampText, stampSize);
    const cx = PAGE_WIDTH - MARGIN_X - stampW / 2 - 20;
    const cy = PAGE_HEIGHT - 220;
    page.drawText(stampText, {
      x: cx - stampW / 2,
      y: cy - stampSize / 3,
      size: stampSize, font: helvBold, color: PRIMARY, opacity: 0.18,
      rotate: { type: RotationTypes.Degrees, angle: -12 },
    });
  }

  return await doc.save();
}

// -- Invoice helpers ---------------------------------------------------------

/** Format a YYYY-MM-DD-ish string as "Aug 8, 2026". Pure. */
function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** Format a qty (stored as int * 100) as a human string. */
function formatQty(qtyX100: number): string {
  if (qtyX100 === 0) return '0';
  if (qtyX100 % 100 === 0) return `${qtyX100 / 100}`;
  return (qtyX100 / 100).toFixed(2);
}

function drawInvKeyValue(
  ctx: DrawCtx, key: string, value: string,
  opts: { color?: ReturnType<typeof rgb> } = {}
): void {
  ctx.page.drawText(key.toUpperCase(), {
    x: MARGIN_X, y: ctx.y, size: 8, font: ctx.fontBold, color: PRIMARY,
  });
  ctx.page.drawText(value, {
    x: MARGIN_X + 76, y: ctx.y, size: 11, font: ctx.font, color: opts.color ?? INK,
  });
  ctx.y -= LINE_HEIGHT;
}

type InvColSpec = { label?: string; text?: string; width: number; align: 'left' | 'right' };

function drawInvTableHeader(ctx: DrawCtx, cols: InvColSpec[]): void {
  ensureSpace(ctx, LINE_HEIGHT + 6);
  ctx.page.drawRectangle({
    x: MARGIN_X - 4, y: ctx.y - 4, width: CONTENT_WIDTH + 8, height: LINE_HEIGHT + 2,
    color: INK_2,
  });
  let x = MARGIN_X;
  for (const col of cols) {
    const text = col.label ?? '';
    if (col.align === 'right') {
      const w = ctx.fontBold.widthOfTextAtSize(text, 9);
      ctx.page.drawText(text, {
        x: x + col.width - w, y: ctx.y, size: 9, font: ctx.fontBold, color: PAPER_2,
      });
    } else {
      ctx.page.drawText(text, { x, y: ctx.y, size: 9, font: ctx.fontBold, color: PAPER_2 });
    }
    x += col.width;
  }
  ctx.y -= LINE_HEIGHT;
}

function drawInvTableRow(ctx: DrawCtx, cols: InvColSpec[]): void {
  let x = MARGIN_X;
  for (const col of cols) {
    const text = col.text ?? '';
    if (col.align === 'right') {
      const w = ctx.font.widthOfTextAtSize(text, 10);
      ctx.page.drawText(text, {
        x: x + col.width - w, y: ctx.y, size: 10, font: ctx.font, color: INK,
      });
    } else {
      ctx.page.drawText(text, { x, y: ctx.y, size: 10, font: ctx.font, color: INK });
    }
    x += col.width;
  }
  ctx.y -= LINE_HEIGHT;
}

// Re-export the renderer as the default export too for convenience.
export default renderBidProposal;
