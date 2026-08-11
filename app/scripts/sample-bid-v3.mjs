/**
 * Sample render for the v3 bid proposal redesign.
 *
 * Standalone — doesn't import from the worker. Uses pdf-lib
 * directly to lay out a single page that matches the image on
 * the landing page (white paper, T logo, big italic serif
 * title, thin horizontal rule, hairline-rule line items
 * table, big serif monthly total).
 *
 * Run: `node scripts/sample-bid-v3.mjs` — writes
 * `tmp/sample-bid-v3.pdf`. Open it to review the design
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
const INK_2 = rgb(0.36, 0.30, 0.44);     // mid-tone for sig lines + borders
const INK_SOFT = rgb(0.30, 0.26, 0.36);  // softer dark for secondary
const HAIRLINE = rgb(0.78, 0.74, 0.69);  // very light warm gray
const PRIMARY = rgb(0.400, 0.200, 0.600); // #663399

// --- Page geometry (US Letter) ---
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 72;          // ~1"
const MARGIN_TOP = 96;
const MARGIN_BOTTOM = 72;

// --- Sample data (matches the image: Bayside Tower cleaning) ---
const sample = {
  proposalDate: '2026-08-04',
  customer: 'Bayside Tower',
  site: '500 Bay St, San Francisco, CA',
  // Each line item now carries the math the operator did. The
  // main row shows the area + total; the sub-line shows the
  // sqft / hours / rate that produced the total. Each line also
  // has a `freq` ("monthly" / "weekly" / "per visit") shown
  // next to the price — the v0.8 card-reference image had this.
  preparedBy: {
    name: 'Acme Cleaning Co.',
    contactEmail: 'hello@acme.example',
    contactPhone: '+1 555 0100',
  },
  // Each line item now carries a `count` — the number of physical
  // instances of that area (e.g. 2 restrooms on the floor, 1 lobby).
  // The PDF sub-line shows the count as "x2" / "x1" so the math is
  // visible at a glance. Per-bid toggle for which sub-categories
  // to show is a separate slice (data model + UI); the sample shows
  // the full set.
  lineItems: [
    { description: 'Lobby',     freq: 'monthly',   count: 1, sqft: 2000, hoursX100: 450, rateCentsPerHour: 5800, totalCents: 120000 },
    { description: 'Offices',   freq: 'monthly',   count: 1, sqft: 3500, hoursX100: 700, rateCentsPerHour: 5800, totalCents: 250000 },
    { description: 'Restrooms', freq: 'monthly',   count: 2, sqft: 1200, hoursX100: 350, rateCentsPerHour: 5800, totalCents: 180000 },
    { description: 'Day porter', freq: 'per visit', count: 1, sqft: 0,    hoursX100: 250, rateCentsPerHour: 5800, totalCents: 117200 },
  ],
  monthlyCents: 120000 + 250000 + 180000 + 117200,
};

const fmt = (cents) => {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
};

const fmtHours = (hundredths) => `${(hundredths / 100).toFixed(1)} hrs`;
const fmtSqft = (n) => n > 0 ? `${n.toLocaleString('en-US')} sqft` : '';

const fmtDate = (iso) => {
  const d = new Date(iso);
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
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
  // Times Bold Italic — closest standard pdf-lib option to the
  // elegant italic serif in the image. If the design locks in,
  // we'll embed Fraunces for the title (custom font, future polish).
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  // =====================================================================
  // 1. T monogram (top-left) — purple square, cream "T" inside.
  // =====================================================================
  const monoSize = 22;
  const monoY = PAGE_H - MARGIN_TOP - monoSize + 4;
  page.drawRectangle({
    x: MARGIN_X, y: monoY, width: monoSize, height: monoSize,
    color: PRIMARY,
  });
  const tChar = 'T';
  const tFontSize = 15;
  const tW = helvBold.widthOfTextAtSize(tChar, tFontSize);
  page.drawText(tChar, {
    x: MARGIN_X + (monoSize - tW) / 2,
    y: monoY + (monoSize - tFontSize) / 2 + 2,
    size: tFontSize, font: helvBold,
    color: PAPER,
  });

  // =====================================================================
  // 2. "Cleaning Proposal" — big italic serif title.
  // =====================================================================
  const titleSize = 32;
  const titleText = 'Cleaning Proposal';
  const titleX = MARGIN_X + monoSize + 14;
  const titleBaselineY = monoY + monoSize - 6;
  page.drawText(titleText, {
    x: titleX, y: titleBaselineY - titleSize + 4,
    size: titleSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 3. Date — top-right corner, small gray.
  // =====================================================================
  const dateStr = fmtDate(sample.proposalDate);
  const dateSize = 9;
  const dateW = helv.widthOfTextAtSize(dateStr, dateSize);
  page.drawText(dateStr, {
    x: PAGE_W - MARGIN_X - dateW, y: titleBaselineY - 6,
    size: dateSize, font: helv, color: INK_SOFT,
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
  // 5. Customer subtitle (e.g. "Bayside Tower")
  //    The "From" branding moved to the bottom-right above the TidySuite
  //    mark (per user feedback 2026-08-11).
  // =====================================================================
  const subSize = 14;
  const subBaselineY = ruleY - 16 - subSize;
  page.drawText(sample.customer, {
    x: MARGIN_X, y: subBaselineY,
    size: subSize, font: helvBold, color: INK,
  });
  const siteSize = 10;
  page.drawText(sample.site, {
    x: MARGIN_X, y: subBaselineY - 16,
    size: siteSize, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 6. "LINE ITEMS" eyebrow.
  // =====================================================================
  // Anchored right under the site address (which is at y=604).
  // Iter 6 (2026-08-11) — user feedback: "you shouldn't have moved
  // the line items down". Eyebrow at 540 (was 440). 64pt gap from
  // site reads as a clean section break. The middle of the page
  // (table → SCOPE block → total) stacks top-to-bottom with no
  // dead zones.
  const itemsEyebrowY = 540;
  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: itemsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });

  // =====================================================================
  // 7. Line items table — description left, freq + price right,
  //    hairline rules between rows.
  //
  //    The card-reference image (the v0.8 mockup) had a small freq
  //    indicator next to each price. We carry that through: a small
  //    "monthly" / "weekly" / "per visit" note next to the dollar
  //    amount, so the customer knows the cadence at a glance.
  //
  //    Each row also has a sub-line with the math
  //    (count · sqft · hours · rate) so the operator's number-
  //    crunching is visible without crowding the main row. The
  //    `count` is shown as "x1" / "x2" / "x3" — the number of
  //    physical instances of that area on the site.
  //
  //    Spacing (generous so the new sub-items — count · sqft · hrs ·
  //    rate — have breathing room. The user (2026-08-11) wants the
  //    sub-line to feel like its own thing, not crammed):
  //      subRowGap = 16pt  main → sub baseline
  //      ruleGap   = 16pt  sub baseline → rule
  //      interRowGap = 18pt  rule → next main baseline
  //      4 rows × (16 + 16 + 18) = 200pt total table height
  //      sub-line indent = 18pt (was 14pt) — extra breathing on the left
  // =====================================================================
  const subRowGap = 16;    // main → sub baseline
  const ruleGap = 16;     // sub baseline → rule
  const interRowGap = 18;  // rule → next main baseline
  const subIndent = 18;    // left indent of sub-line under main row

  // Baseline of the first main row.
  let mainRowY = itemsEyebrowY - 20;
  // Track the last sub-row baseline so the heavy rule + bottom
  // block can anchor to it. The loop's mainRowY ends PAST the last
  // row (one interRowGap below the imaginary rule), so we can't
  // use it for the heavy rule.
  let lastSubRowY = mainRowY;

  for (let i = 0; i < sample.lineItems.length; i++) {
    const li = sample.lineItems[i];
    // ---- Main row: description (left) + price + freq (right). ----
    page.drawText(li.description, {
      x: MARGIN_X, y: mainRowY,
      size: 11, font: helv, color: INK,
    });
    // Price, right-aligned.
    const priceText = fmt(li.totalCents);
    const priceW = helv.widthOfTextAtSize(priceText, 11);
    const priceX = PAGE_W - MARGIN_X - priceW;
    page.drawText(priceText, {
      x: priceX, y: mainRowY,
      size: 11, font: helv, color: INK,
    });
    // Freq note — 10pt helv, INK_SOFT, sitting just LEFT of the
    // price. "monthly" / "weekly" / "per visit". Bumped from 9→10pt
    // and gap 14→20 (iter 5, 2026-08-11) so the freq column reads
    // as a peer of the price, not an afterthought.
    const freqText = li.freq;
    const freqW = helv.widthOfTextAtSize(freqText, 10);
    page.drawText(freqText, {
      x: priceX - freqW - 20, y: mainRowY,
      size: 10, font: helv, color: INK_SOFT,
    });

    // ---- Sub-line: the math (count · sqft · hours · rate). ----
    // The `count` is shown as "x1" / "x2" / "x3" so the math
    // (per-unit numbers) is visible at a glance. The list of
    // parts shown is the FULL set for the sample — per-bid
    // toggles (data + UI) come in a separate slice.
    const subRowY = mainRowY - subRowGap;
    lastSubRowY = subRowY;
    const parts = [];
    parts.push(`x${li.count}`);
    if (li.sqft > 0) parts.push(fmtSqft(li.sqft));
    parts.push(fmtHours(li.hoursX100));
    parts.push(`${fmt(li.rateCentsPerHour)}/hr`);
    const subText = parts.join('  ·  ');
    if (subText) {
      page.drawText(subText, {
        x: MARGIN_X + subIndent, y: subRowY,
        size: 9, font: helv, color: INK_SOFT,
      });
    }

    // ---- Hairline rule between rows (skip on the last). ----
    const isLast = i === sample.lineItems.length - 1;
    if (!isLast) {
      const ruleY = subRowY - ruleGap;
      page.drawLine({
        start: { x: MARGIN_X, y: ruleY },
        end: { x: PAGE_W - MARGIN_X, y: ruleY },
        thickness: 0.5, color: HAIRLINE,
      });
    }

    // ---- Advance to the next row. ----
    mainRowY = subRowY - ruleGap - interRowGap;
  }

  // =====================================================================
  // 8. Heavier rule above the SCOPE block.
  // =====================================================================
  // The heavy rule sits ruleGap below the LAST sub-row baseline.
  // (Previously this used mainRowY - subRowGap - ruleGap, which
  // was wrong — mainRowY is past the last row after the loop.)
  const heavyRuleY = lastSubRowY - ruleGap;
  page.drawLine({
    start: { x: MARGIN_X, y: heavyRuleY },
    end: { x: PAGE_W - MARGIN_X, y: heavyRuleY },
    thickness: 1.0, color: INK,
  });

  // =====================================================================
  // 8.5. SCOPE block — fills the middle of the page so the layout
  //      reads top-to-bottom without dead space. Iter 6 (2026-08-11):
  //      added after user said the page was "all fucked up" with the
  //      line items in the middle and a big empty zone below.
  //
  //      "SCOPE OF WORK" eyebrow + 3 bullet lines (10pt helv, ink-soft).
  //      Then a thinner rule above the total block.
  // =====================================================================
  const scopeEyebrowY = heavyRuleY - 22;
  page.drawText('SCOPE OF WORK', {
    x: MARGIN_X, y: scopeEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  // Bullet lines, 14pt apart. Each is 10pt helv, ink-soft, with a
  // small em-dash bullet so they read as a tight list, not a
  // paragraph. Six lines fills the middle of the page (iter 6,
  // 2026-08-11) so the total sits closer to the bottom and the
  // gap between the signature lines and "From" is comfortable.
  const scopeLines = [
    'Janitorial service Mon / Wed / Fri evenings, 6:00 PM – 10:00 PM',
    'All labor, supplies (soap, paper, liners), and equipment included',
    'Site walkthrough every 90 days with building contact',
    'Pricing valid for 30 days from proposal date',
    '30-day cancellation notice required',
    'Net 30 invoicing; ACH preferred',
  ];
  let scopeY = scopeEyebrowY - 14;
  for (const line of scopeLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y: scopeY,
      size: 10, font: helv, color: INK_SOFT,
    });
    scopeY -= 14;
  }
  // Thin rule above the total block.
  const totalRuleY = scopeY - 14;
  page.drawLine({
    start: { x: MARGIN_X, y: totalRuleY },
    end: { x: PAGE_W - MARGIN_X, y: totalRuleY },
    thickness: 0.5, color: HAIRLINE,
  });

  // =====================================================================
  // 9. "Monthly Total" + big italic serif total.
  //    Iter 6 (2026-08-11): the SCOPE block fills the middle, so
  //    the total amount now sits right under the SCOPE block. The
  //    amount baseline is anchored 28pt below the thin rule above
  //    (= totalRuleY - 28) so the cap top of the 28pt amount
  //    aligns with the rule.
  // =====================================================================
  const totalAmountY = totalRuleY - 28;
  // Label baseline aligned with the cap-top of the 28pt amount
  // (cap top is at totalAmountY + 22; for an 11pt label, baseline
  // = cap top - 9 ≈ totalAmountY + 13).
  const labelBaseline = totalAmountY + 13;
  page.drawText('Monthly Total', {
    x: MARGIN_X, y: labelBaseline,
    size: 11, font: helv, color: INK_SOFT,
  });
  const totalText = fmt(sample.monthlyCents);
  const totalSize = 28;
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, totalSize);
  page.drawText(totalText, {
    x: PAGE_W - MARGIN_X - totalW, y: totalAmountY,
    size: totalSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 10. Signature block — between the total and the "From" / footer.
  //     Thin rule, then "ACCEPTED BY" (left) + "DATE" (right)
  //     labels, then signature lines below.
  // =====================================================================
  // Thin rule above the labels, ~28pt below the total amount.
  const sigRuleY = totalAmountY - 28;
  page.drawLine({
    start: { x: MARGIN_X, y: sigRuleY },
    end: { x: PAGE_W - MARGIN_X, y: sigRuleY },
    thickness: 0.5, color: HAIRLINE,
  });
  // Labels (8pt, uppercase, ink-soft).
  const sigLabelY = sigRuleY - 10;
  page.drawText('ACCEPTED BY', {
    x: MARGIN_X, y: sigLabelY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  page.drawText('DATE', {
    x: PAGE_W - MARGIN_X - 130, y: sigLabelY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  // Signature lines (0.7pt, ink-2, 200pt wide left, 120pt wide right).
  const sigLineY = sigLabelY - 16;
  page.drawLine({
    start: { x: MARGIN_X + 90, y: sigLineY },
    end: { x: MARGIN_X + 290, y: sigLineY },
    thickness: 0.7, color: INK_2,
  });
  page.drawLine({
    start: { x: PAGE_W - MARGIN_X - 130, y: sigLineY },
    end: { x: PAGE_W - MARGIN_X, y: sigLineY },
    thickness: 0.7, color: INK_2,
  });

  // =====================================================================
  // 11. "From" branding — right-aligned, sits in its own block ABOVE
  //     the footer rule with breathing room on both sides.
  //
  //     Bottom-up layout (iter 5):
  //       footer text baseline   = MARGIN_BOTTOM - 16   (= 56)
  //       footer rule            = footerY + 10         (= 66)
  //       fromY                  = MARGIN_BOTTOM + 14   (= 86)
  //       signature line         = 116  (30pt above fromY)
  //     Comfortable spacing between the sig line and the From
  //     baseline, plus 20pt between From and the footer rule.
  // =====================================================================
  const fromText = `From ${sample.preparedBy.name}  ·  ${sample.preparedBy.contactEmail}  ·  ${sample.preparedBy.contactPhone}`;
  const fromSize = 9;
  const fromW = helv.widthOfTextAtSize(fromText, fromSize);
  const fromY = MARGIN_BOTTOM + 14;
  page.drawText(fromText, {
    x: PAGE_W - MARGIN_X - fromW, y: fromY,
    size: fromSize, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 12. Footer — small brand line, bottom.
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
  const rightFoot = `Proposal  ·  ${sample.proposalDate}`;
  const rfW = helv.widthOfTextAtSize(rightFoot, 9);
  page.drawText(rightFoot, {
    x: PAGE_W - MARGIN_X - rfW, y: footerY,
    size: 9, font: helv, color: INK_SOFT,
  });

  return doc.save();
}

const out = join(__dirname, '..', '..', 'tmp', 'sample-bid-v3.pdf');
mkdirSync(dirname(out), { recursive: true });
const bytes = await build();
writeFileSync(out, bytes);
console.log(`Wrote ${bytes.length} bytes to ${out}`);
