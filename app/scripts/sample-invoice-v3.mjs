/**
 * Sample render for the v3 invoice redesign.
 *
 * Standalone — doesn't import from the worker. Uses pdf-lib
 * directly to lay out a single page that matches the proposal
 * v3 design language (T monogram, big italic serif headline,
 * cream paper, TidySuite brand tokens).
 *
 * Run: `node scripts/sample-invoice-v3.mjs` — writes
 * `tmp/sample-invoice-v3.pdf`. Open it to review the design
 * before locking in.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFDocument, StandardFonts, rgb, RotationTypes,
} from '/Users/mo/Documents/tidy-software/tidy/app/node_modules/.pnpm/pdf-lib@1.17.1/node_modules/pdf-lib/cjs/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// --- Brand tokens (lock in here, then mirror to lib/page.ts) ---
const PAPER = rgb(0.961, 0.937, 0.902);   // #F5EFE6
const INK = rgb(0.141, 0.082, 0.220);     // #241538
const INK_2 = rgb(0.290, 0.239, 0.361);  // mid-tone (sig lines + borders)
const INK_SOFT = rgb(0.302, 0.259, 0.345); // secondary text
const PRIMARY = rgb(0.400, 0.200, 0.600); // #663399
const HAIRLINE = rgb(0.780, 0.745, 0.694); // very light warm gray

// --- Page geometry (US Letter) ---
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 72;
const MARGIN_TOP = 96;
const MARGIN_BOTTOM = 72;

// --- Sample data (Bayside Tower — matches the proposal sample) ---
const sample = {
  invoiceNumber: 'INV-2026-0001',
  invoiceDate: '2026-08-04',
  dueDate: '2026-09-04',  // net 30
  status: 'sent',
  customer: {
    name: 'Bayside Tower',
    contactName: 'Sarah Lin',
    address: '500 Bay St, San Francisco, CA',
    contactEmail: '[email protected]',
    contactPhone: '+1 555 0150',
  },
  preparedBy: {
    name: 'Acme Cleaning Co.',
    contactEmail: 'hello@acme.example',
    contactPhone: '+1 555 0100',
  },
  lineItems: [
    { description: 'Lobby — nightly cleaning (Aug 2026)',    qtyX100: 2200, rateCents: 5800, totalCents: 127600 },
    { description: 'Offices — nightly cleaning (Aug 2026)',  qtyX100: 4400, rateCents: 5800, totalCents: 255200 },
    { description: 'Restrooms — nightly cleaning (Aug 2026)', qtyX100: 2200, rateCents: 5800, totalCents: 127600 },
    { description: 'Day porter — daytime coverage (Aug 2026)', qtyX100: 1600, rateCents: 5800, totalCents:  92800 },
  ],
  subtotalCents: 603200,
  taxCents: 0,
  totalCents: 603200,
  notes: 'Thank you for your continued partnership. Please reference the invoice number on your payment.',
};

const fmt = (cents) => {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
};

const fmtHours = (qtyX100) => {
  if (qtyX100 === 0) return '0';
  if (qtyX100 % 100 === 0) return `${qtyX100 / 100}`;
  return (qtyX100 / 100).toFixed(2);
};

const fmtDate = (iso) => {
  const d = new Date(iso);
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
};

const fmtShortDate = (iso) => {
  const d = new Date(iso);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
};

async function build() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE_W, PAGE_H]);

  // Paper background.
  page.drawRectangle({
    x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: PAPER,
  });

  // --- Fonts ---
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const helvOblique = await doc.embedFont(StandardFonts.HelveticaOblique);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  // =====================================================================
  // 1. T monogram (top-left) — purple square, cream "T" inside.
  // =====================================================================
  const monoSize = 22;
  const monoY = PAGE_H - MARGIN_TOP - monoSize + 4;
  page.drawRectangle({
    x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY,
  });
  const tFontSize = 15;
  const tW = helvBold.widthOfTextAtSize('T', tFontSize);
  page.drawText('T', {
    x: MARGIN_X + (monoSize - tW) / 2,
    y: monoY + (monoSize - tFontSize) / 2 + 2,
    size: tFontSize, font: helvBold, color: PAPER,
  });

  // =====================================================================
  // 2. "Invoice" — big italic serif title.
  // =====================================================================
  const titleSize = 32;
  const titleText = 'Invoice';
  const titleX = MARGIN_X + monoSize + 14;
  const titleBaselineY = monoY + monoSize - 6;
  page.drawText(titleText, {
    x: titleX, y: titleBaselineY - titleSize + 4,
    size: titleSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 3. Issue date — top-right corner.
  // =====================================================================
  const dateStr = fmtDate(sample.invoiceDate);
  const dateW = helv.widthOfTextAtSize(dateStr, 9);
  page.drawText(dateStr, {
    x: PAGE_W - MARGIN_X - dateW, y: titleBaselineY - 6,
    size: 9, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 4. Horizontal purple rule under the title.
  // =====================================================================
  const ruleY = monoY - 28;
  page.drawLine({
    start: { x: MARGIN_X, y: ruleY },
    end: { x: PAGE_W - MARGIN_X, y: ruleY },
    thickness: 0.75, color: PRIMARY,
  });

  // =====================================================================
  // 5. BILL TO block (left) + invoice meta (right).
  //    The proposal has a single customer line; the invoice needs
  //    the full billing address + invoice # / due date / status.
  // =====================================================================
  const subBaselineY = ruleY - 16 - 14;
  page.drawText('BILL TO', {
    x: MARGIN_X, y: subBaselineY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  // Customer name + details.
  const customerNameY = subBaselineY - 14;
  page.drawText(sample.customer.name, {
    x: MARGIN_X, y: customerNameY,
    size: 13, font: helvBold, color: INK,
  });
  let custY = customerNameY - 12;
  if (sample.customer.contactName) {
    page.drawText(sample.customer.contactName, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (sample.customer.address) {
    page.drawText(sample.customer.address, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (sample.customer.contactEmail) {
    page.drawText(sample.customer.contactEmail, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (sample.customer.contactPhone) {
    page.drawText(sample.customer.contactPhone, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
  }

  // Invoice meta block (right column, anchored at the title rule).
  // Format: small key (8pt helv bold, ink-soft) + value (11pt helv, ink)
  // on the same row. Right-aligned values.
  const metaColX = PAGE_W - MARGIN_X - 200;
  const metaValueX = PAGE_W - MARGIN_X;
  let metaY = subBaselineY;
  const drawMetaRow = (key, value, opts = {}) => {
    page.drawText(key.toUpperCase(), {
      x: metaColX, y: metaY,
      size: 8, font: helvBold, color: INK_SOFT,
    });
    const valueText = value;
    const vW = helv.widthOfTextAtSize(valueText, 11);
    page.drawText(valueText, {
      x: metaValueX - vW, y: metaY,
      size: 11, font: opts.bold ? helvBold : helv, color: opts.color ?? INK,
    });
    metaY -= 14;
  };
  drawMetaRow('Invoice #', sample.invoiceNumber, { bold: true });
  drawMetaRow('Issued', fmtShortDate(sample.invoiceDate));
  if (sample.dueDate) {
    drawMetaRow('Due', fmtShortDate(sample.dueDate), { bold: true });
  }
  // Status — color-coded. sent/draft/paid/overdue
  const statusColor = sample.status === 'paid' ? PRIMARY
    : sample.status === 'overdue' ? rgb(0.78, 0.35, 0.24)
    : sample.status === 'sent' ? INK
    : INK_SOFT;
  drawMetaRow('Status', sample.status.toUpperCase(), { color: statusColor, bold: true });

  // =====================================================================
  // 6. LINE ITEMS table — adaptive layout by line count.
  //
  //    Branch on line count (locked 2026-08-11, matches the proposal):
  //      1-4 items   → 1-column, full v3 design (11pt body, 28pt total)
  //      5-8 items   → 1-column, compressed   (10pt body, 24pt total)
  //      9-16 items  → 2-column, tight         (9pt body,  22pt total)
  //      > 16 items  → throw (use the long-bid template — future slice)
  //
  //    The invoice is simpler than the proposal (no sub-line, no
  //    SCOPE block, no signature block), so the 8-item threshold
  //    fits even more comfortably. Same cap for consistency.
  // =====================================================================
  const itemCount = sample.lineItems.length;
  if (itemCount > 16) {
    throw new Error(
      `Invoice has ${itemCount} line items; the v3 one-page template caps at 16. ` +
      `Use a multi-page template for larger invoices.`,
    );
  }
  const useTwoColumn = itemCount > 8;

  // Per-branch settings.
  const invSettings = useTwoColumn
    ? {
        mainSize: 9,
        rowGap: 14,
        itemsEyebrowY: 470,
        totalSize: 22,
      }
    : itemCount > 4
    ? {
        mainSize: 10,
        rowGap: 18,
        itemsEyebrowY: 470,
        totalSize: 24,
      }
    : {
        mainSize: 11,
        rowGap: 24,
        itemsEyebrowY: 470,
        totalSize: 28,
      };

  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: invSettings.itemsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });

  /** Draw one column of the line items table. Returns the last row baseline. */
  function drawInvColumn(items, colX, colWidth, startY) {
    const sz = invSettings.mainSize;
    const tableHeaderY = startY - 14;
    page.drawText('DESCRIPTION', {
      x: colX, y: tableHeaderY,
      size: 8, font: helvBold, color: INK_SOFT,
    });
    // Right edges, scaled to column width.
    const qtyRightX = colX + colWidth - 140;
    const rateRightX = colX + colWidth - 70;
    const totalRightX = colX + colWidth;
    const drawRightHeader = (text, xRight) => {
      const w = helvBold.widthOfTextAtSize(text, 8);
      page.drawText(text, {
        x: xRight - w, y: tableHeaderY,
        size: 8, font: helvBold, color: INK_SOFT,
      });
    };
    drawRightHeader('QTY', qtyRightX);
    drawRightHeader('RATE', rateRightX);
    drawRightHeader('TOTAL', totalRightX);
    // Hairline under the header row.
    page.drawLine({
      start: { x: colX, y: tableHeaderY - 4 },
      end: { x: colX + colWidth, y: tableHeaderY - 4 },
      thickness: 0.5, color: HAIRLINE,
    });

    let rowY = tableHeaderY - 20;
    for (let i = 0; i < items.length; i++) {
      const li = items[i];
      page.drawText(li.description, {
        x: colX, y: rowY,
        size: sz, font: helv, color: INK,
      });
      const qtyText = fmtHours(li.qtyX100) + ' hrs';
      const qtyW = helv.widthOfTextAtSize(qtyText, sz);
      page.drawText(qtyText, {
        x: qtyRightX - qtyW, y: rowY,
        size: sz, font: helv, color: INK,
      });
      const rateText = fmt(li.rateCents);
      const rateW = helv.widthOfTextAtSize(rateText, sz);
      page.drawText(rateText, {
        x: rateRightX - rateW, y: rowY,
        size: sz, font: helv, color: INK,
      });
      const totText = fmt(li.totalCents);
      const totW = helvBold.widthOfTextAtSize(totText, sz);
      page.drawText(totText, {
        x: totalRightX - totW, y: rowY,
        size: sz, font: helvBold, color: INK,
      });
      if (i < items.length - 1) {
        page.drawLine({
          start: { x: colX, y: rowY - 8 },
          end: { x: colX + colWidth, y: rowY - 8 },
          thickness: 0.5, color: HAIRLINE,
        });
      }
      rowY -= invSettings.rowGap;
    }
    return rowY;
  }

  let lastRowY;
  let totalRightX;
  if (!useTwoColumn) {
    const colWidth = PAGE_W - MARGIN_X * 2;
    lastRowY = drawInvColumn(sample.lineItems, MARGIN_X, colWidth, invSettings.itemsEyebrowY);
    totalRightX = PAGE_W - MARGIN_X;
  } else {
    const colGap = 24;
    const colWidth = (PAGE_W - MARGIN_X * 2 - colGap) / 2;
    const colXLeft = MARGIN_X;
    const colXRight = MARGIN_X + colWidth + colGap;
    const startY = invSettings.itemsEyebrowY;
    const half = Math.ceil(sample.lineItems.length / 2);
    const col1 = sample.lineItems.slice(0, half);
    const col2 = sample.lineItems.slice(half);
    const lastRow1 = drawInvColumn(col1, colXLeft, colWidth, startY);
    const lastRow2 = drawInvColumn(col2, colXRight, colWidth, startY);
    lastRowY = Math.min(lastRow1, lastRow2);
    totalRightX = PAGE_W - MARGIN_X;
  }
  // Heavy rule below the table.
  page.drawLine({
    start: { x: MARGIN_X, y: lastRowY + 4 },
    end: { x: PAGE_W - MARGIN_X, y: lastRowY + 4 },
    thickness: 1.0, color: INK,
  });
  let rowY = lastRowY - 14;

  // =====================================================================
  // 7. PAYMENT TERMS block (full width, mirrors the proposal's SCOPE).
  //    Eyebrow + 3 bullets at 14pt apart, then a thin rule.
  // =====================================================================
  const termsEyebrowY = rowY;
  page.drawText('PAYMENT TERMS', {
    x: MARGIN_X, y: termsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  const termsLines = [
    'Payment is due by the due date above.',
    'A 1.5% per-month late fee applies to overdue balances.',
    'Please reference the invoice number on your payment.',
  ];
  let termsY = termsEyebrowY - 14;
  for (const line of termsLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y: termsY,
      size: 10, font: helv, color: INK_SOFT,
    });
    termsY -= 14;
  }
  // Thin rule above the totals block.
  const totalRuleY = termsY - 14;
  page.drawLine({
    start: { x: MARGIN_X, y: totalRuleY },
    end: { x: PAGE_W - MARGIN_X, y: totalRuleY },
    thickness: 0.5, color: HAIRLINE,
  });

  // =====================================================================
  // 8. Totals block (right-aligned under the thin rule).
  //    Subtotal / Tax (if non-zero) / Total Due.
  //    Total Due is the visual hero — 28pt Times Bold Italic.
  //    Matches the proposal's Monthly Total treatment.
  // =====================================================================
  let totY = totalRuleY - 16;
  page.drawText('Subtotal', {
    x: MARGIN_X, y: totY,
    size: 11, font: helv, color: INK_SOFT,
  });
  let amtW = helv.widthOfTextAtSize(fmt(sample.subtotalCents), 11);
  page.drawText(fmt(sample.subtotalCents), {
    x: totalRightX - amtW, y: totY,
    size: 11, font: helv, color: INK,
  });
  totY -= 16;
  if (sample.taxCents !== 0) {
    page.drawText('Tax', {
      x: MARGIN_X, y: totY,
      size: 11, font: helv, color: INK_SOFT,
    });
    amtW = helv.widthOfTextAtSize(fmt(sample.taxCents), 11);
    page.drawText(fmt(sample.taxCents), {
      x: totalRightX - amtW, y: totY,
      size: 11, font: helv, color: INK,
    });
    totY -= 20;
  } else {
    totY -= 4;
  }
  const totalAmountY = totY - invSettings.totalSize;
  page.drawText('Total Due', {
    x: MARGIN_X, y: totalAmountY + (invSettings.totalSize * 0.78 - 9),
    size: 11, font: helv, color: INK_SOFT,
  });
  const totalText = fmt(sample.totalCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, invSettings.totalSize);
  page.drawText(totalText, {
    x: totalRightX - totalW, y: totalAmountY,
    size: invSettings.totalSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 10. From branding — right-aligned, above footer.
  // =====================================================================
  const fromParts = [`From ${sample.preparedBy.name}`];
  if (sample.preparedBy.contactEmail) fromParts.push(sample.preparedBy.contactEmail);
  if (sample.preparedBy.contactPhone) fromParts.push(sample.preparedBy.contactPhone);
  const fromText = fromParts.join('  ·  ');
  const fromSize = 9;
  const fromW = helv.widthOfTextAtSize(fromText, fromSize);
  const fromY = MARGIN_BOTTOM + 14;
  page.drawText(fromText, {
    x: PAGE_W - MARGIN_X - fromW, y: fromY,
    size: fromSize, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 11. Footer — small brand line at the bottom.
  // =====================================================================
  const footerY = MARGIN_BOTTOM - 16;
  page.drawLine({
    start: { x: MARGIN_X, y: footerY + 10 },
    end: { x: PAGE_W - MARGIN_X, y: footerY + 10 },
    thickness: 0.5, color: HAIRLINE,
  });
  page.drawText('TidySuite', {
    x: MARGIN_X, y: footerY,
    size: 9, font: helvBold, color: PRIMARY,
  });
  page.drawText('  ·  tidyhq.app', {
    x: MARGIN_X + 30, y: footerY,
    size: 9, font: helv, color: INK_SOFT,
  });
  // Right side: "Invoice · <number>"
  const rightFoot = `Invoice  ·  ${sample.invoiceNumber}`;
  const rfW = helv.widthOfTextAtSize(rightFoot, 9);
  page.drawText(rightFoot, {
    x: PAGE_W - MARGIN_X - rfW, y: footerY,
    size: 9, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 12. PAID stamp (top-right, rotated -12°, semi-transparent primary).
  //     Only renders when status === 'paid'. The current sample is
  //     'sent' so the stamp is hidden. To preview the stamp, set
  //     `status: 'paid'` in the sample above.
  // =====================================================================
  if (sample.status === 'paid') {
    const stampText = 'PAID';
    const stampSize = 80;
    const stampW = helvBold.widthOfTextAtSize(stampText, stampSize);
    const stampX = PAGE_W - MARGIN_X - stampW - 30;
    const stampY = PAGE_H - 380;
    page.drawText(stampText, {
      x: stampX,
      y: stampY,
      size: stampSize, font: helvBold, color: PRIMARY, opacity: 0.22,
      rotate: { type: RotationTypes.Degrees, angle: -12 },
    });
  }

  return doc.save();
}

const out = join(__dirname, '..', '..', 'tmp', 'sample-invoice-v3.pdf');
mkdirSync(dirname(out), { recursive: true });
const bytes = await build();
writeFileSync(out, bytes);
console.log(`Wrote ${bytes.length} bytes to ${out}`);
