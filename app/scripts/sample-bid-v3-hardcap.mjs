/**
 * Hard-cap sample (16 line items) — validates the v3 layout at
 * its single-page limit. Run:
 *   node scripts/sample-bid-v3-hardcap.mjs
 * Writes tmp/sample-bid-v3-hardcap.pdf.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFDocument, StandardFonts, rgb,
} from '/Users/mo/Documents/tidy-software/tidy/app/node_modules/.pnpm/pdf-lib@1.17.1/node_modules/pdf-lib/cjs/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PAPER = rgb(0.961, 0.937, 0.902);
const INK = rgb(0.141, 0.082, 0.220);
const INK_2 = rgb(0.290, 0.239, 0.361);
const INK_SOFT = rgb(0.302, 0.259, 0.345);
const PRIMARY = rgb(0.400, 0.200, 0.600);
const HAIRLINE = rgb(0.780, 0.745, 0.694);

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 72;
const MARGIN_TOP = 96;
const MARGIN_BOTTOM = 72;

const sample = {
  proposalDate: '2026-08-11',
  customer: 'Westgate Corporate Plaza',
  site: '1200 Westgate Ave, Los Angeles, CA',
  preparedBy: {
    name: 'Acme Cleaning Co.',
    contactEmail: 'hello@acme.example',
    contactPhone: '+1 555 0100',
  },
  // 16 distinct area types — typical large commercial building.
  // Real-world bids top out around 10-12; this validates the
  // layout at the v3 single-page hard cap.
  lineItems: [
    { description: 'Lobby',            freq: 'monthly',   count: 1, sqft: 3500, hoursX100: 600, rateCentsPerHour: 5800, totalCents: 348000 },
    { description: 'Reception',        freq: 'monthly',   count: 1, sqft:  800, hoursX100: 150, rateCentsPerHour: 5800, totalCents:  87000 },
    { description: 'Conference A',     freq: 'monthly',   count: 4, sqft: 2400, hoursX100: 400, rateCentsPerHour: 5800, totalCents: 232000 },
    { description: 'Conference B',     freq: 'monthly',   count: 2, sqft:  900, hoursX100: 150, rateCentsPerHour: 5800, totalCents:  87000 },
    { description: 'Open offices',     freq: 'monthly',   count: 1, sqft: 8500, hoursX100: 1200,rateCentsPerHour: 5800, totalCents: 696000 },
    { description: 'Private offices',  freq: 'monthly',   count: 1, sqft: 4200, hoursX100: 700, rateCentsPerHour: 5800, totalCents: 406000 },
    { description: 'Break rooms',      freq: 'monthly',   count: 3, sqft:  900, hoursX100: 200, rateCentsPerHour: 5800, totalCents: 116000 },
    { description: 'Restrooms (men)',  freq: 'monthly',   count: 2, sqft:  600, hoursX100: 200, rateCentsPerHour: 5800, totalCents: 116000 },
    { description: 'Restrooms (women)',freq: 'monthly',   count: 2, sqft:  600, hoursX100: 200, rateCentsPerHour: 5800, totalCents: 116000 },
    { description: 'Single-use',       freq: 'monthly',   count: 1, sqft:  120, hoursX100:  50, rateCentsPerHour: 5800, totalCents:  29000 },
    { description: 'Hallways',         freq: 'monthly',   count: 1, sqft: 3200, hoursX100: 300, rateCentsPerHour: 5800, totalCents: 174000 },
    { description: 'Stairwells',       freq: 'monthly',   count: 2, sqft:  800, hoursX100: 150, rateCentsPerHour: 5800, totalCents:  87000 },
    { description: 'Elevator cabs',    freq: 'monthly',   count: 3, sqft:  120, hoursX100:  75, rateCentsPerHour: 5800, totalCents:  43500 },
    { description: 'Loading dock',     freq: 'weekly',    count: 1, sqft: 1500, hoursX100: 250, rateCentsPerHour: 5800, totalCents: 145000 },
    { description: 'Day porter',       freq: 'per visit', count: 1, sqft: 0,    hoursX100: 800, rateCentsPerHour: 5800, totalCents: 464000 },
    { description: 'Window interior',  freq: 'monthly',   count: 1, sqft: 0,    hoursX100: 400, rateCentsPerHour: 5800, totalCents: 232000 },
  ],
  monthlyCents: 0,
};
sample.monthlyCents = sample.lineItems.reduce((s, li) => s + li.totalCents, 0);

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
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: PAPER });
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  // 1. T monogram
  const monoSize = 22;
  const monoY = PAGE_H - MARGIN_TOP - monoSize + 4;
  page.drawRectangle({ x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY });
  const tW = helvBold.widthOfTextAtSize('T', 15);
  page.drawText('T', { x: MARGIN_X + (monoSize - tW) / 2, y: monoY + (monoSize - 15) / 2 + 2, size: 15, font: helvBold, color: PAPER });

  // 2. Title
  const titleBaselineY = monoY + monoSize - 6;
  page.drawText('Cleaning Proposal', { x: MARGIN_X + monoSize + 14, y: titleBaselineY - 32 + 4, size: 32, font: timesBoldItalic, color: INK });

  // 3. Date
  const dateStr = fmtDate(sample.proposalDate);
  const dateW = helv.widthOfTextAtSize(dateStr, 9);
  page.drawText(dateStr, { x: PAGE_W - MARGIN_X - dateW, y: titleBaselineY - 6, size: 9, font: helv, color: INK_SOFT });

  // 4. Rule
  const ruleY = monoY - 28;
  page.drawLine({ start: { x: MARGIN_X, y: ruleY }, end: { x: PAGE_W - MARGIN_X, y: ruleY }, thickness: 0.75, color: PRIMARY });

  // 5. Customer + site
  const subBaselineY = ruleY - 16 - 14;
  page.drawText(sample.customer, { x: MARGIN_X, y: subBaselineY, size: 14, font: helvBold, color: INK });
  page.drawText(sample.site, { x: MARGIN_X, y: subBaselineY - 16, size: 10, font: helv, color: INK_SOFT });

  // 6. LINE ITEMS eyebrow
  const itemsEyebrowY = 540;
  page.drawText('LINE ITEMS', { x: MARGIN_X, y: itemsEyebrowY, size: 9, font: helvBold, color: INK_SOFT });

  // 7. Table — at 16 rows with the current spacing (16/16/18),
  //    lastSubRowY is the key constraint. We compress subRowGap
  //    to 12 and ruleGap to 12 to fit 16 rows + SCOPE block + total
  //    + sig + From + footer on one page.
  const subRowGap = 12;
  const ruleGap = 12;
  const interRowGap = 14;
  const subIndent = 14;
  let mainRowY = itemsEyebrowY - 20;
  let lastSubRowY = mainRowY;
  for (let i = 0; i < sample.lineItems.length; i++) {
    const li = sample.lineItems[i];
    page.drawText(li.description, { x: MARGIN_X, y: mainRowY, size: 10, font: helv, color: INK });
    const priceText = fmt(li.totalCents);
    const priceW = helv.widthOfTextAtSize(priceText, 10);
    const priceX = PAGE_W - MARGIN_X - priceW;
    page.drawText(priceText, { x: priceX, y: mainRowY, size: 10, font: helv, color: INK });
    const freqW = helv.widthOfTextAtSize(li.freq, 9);
    page.drawText(li.freq, { x: priceX - freqW - 16, y: mainRowY, size: 9, font: helv, color: INK_SOFT });

    const subRowY = mainRowY - subRowGap;
    lastSubRowY = subRowY;
    const parts = [`x${li.count}`];
    if (li.sqft > 0) parts.push(fmtSqft(li.sqft));
    parts.push(fmtHours(li.hoursX100));
    parts.push(`${fmt(li.rateCentsPerHour)}/hr`);
    const subText = parts.join('  ·  ');
    page.drawText(subText, { x: MARGIN_X + subIndent, y: subRowY, size: 8, font: helv, color: INK_SOFT });

    if (i < sample.lineItems.length - 1) {
      page.drawLine({ start: { x: MARGIN_X, y: subRowY - ruleGap }, end: { x: PAGE_W - MARGIN_X, y: subRowY - ruleGap }, thickness: 0.5, color: HAIRLINE });
    }
    mainRowY = subRowY - ruleGap - interRowGap;
  }

  // 8. Heavy rule
  const heavyRuleY = lastSubRowY - ruleGap;
  page.drawLine({ start: { x: MARGIN_X, y: heavyRuleY }, end: { x: PAGE_W - MARGIN_X, y: heavyRuleY }, thickness: 1.0, color: INK });

  // 8.5 SCOPE — shorter at hard cap to keep the page tight.
  const scopeLines = [
    'Janitorial service Mon / Wed / Fri evenings, 6:00 PM – 10:00 PM',
    'All labor, supplies, and equipment included',
    'Pricing valid for 30 days from proposal date',
    'Net 30 invoicing; ACH preferred',
  ];
  const scopeEyebrowY = heavyRuleY - 18;
  page.drawText('SCOPE OF WORK', { x: MARGIN_X, y: scopeEyebrowY, size: 9, font: helvBold, color: INK_SOFT });
  let scopeY = scopeEyebrowY - 12;
  for (const line of scopeLines) {
    page.drawText('—  ' + line, { x: MARGIN_X, y: scopeY, size: 9, font: helv, color: INK_SOFT });
    scopeY -= 12;
  }
  const totalRuleY = scopeY - 10;
  page.drawLine({ start: { x: MARGIN_X, y: totalRuleY }, end: { x: PAGE_W - MARGIN_X, y: totalRuleY }, thickness: 0.5, color: HAIRLINE });

  // 9. Total
  const totalAmountY = totalRuleY - 22;
  const labelBaseline = totalAmountY + 11;
  page.drawText('Monthly Total', { x: MARGIN_X, y: labelBaseline, size: 10, font: helv, color: INK_SOFT });
  const totalText = fmt(sample.monthlyCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, 22);
  page.drawText(totalText, { x: PAGE_W - MARGIN_X - totalW, y: totalAmountY, size: 22, font: timesBoldItalic, color: INK });

  // 10. Sig block
  const sigRuleY = totalAmountY - 22;
  page.drawLine({ start: { x: MARGIN_X, y: sigRuleY }, end: { x: PAGE_W - MARGIN_X, y: sigRuleY }, thickness: 0.5, color: HAIRLINE });
  const sigLabelY = sigRuleY - 9;
  page.drawText('ACCEPTED BY', { x: MARGIN_X, y: sigLabelY, size: 8, font: helvBold, color: INK_SOFT });
  page.drawText('DATE', { x: PAGE_W - MARGIN_X - 130, y: sigLabelY, size: 8, font: helvBold, color: INK_SOFT });
  const sigLineY = sigLabelY - 14;
  page.drawLine({ start: { x: MARGIN_X + 90, y: sigLineY }, end: { x: MARGIN_X + 290, y: sigLineY }, thickness: 0.7, color: INK_2 });
  page.drawLine({ start: { x: PAGE_W - MARGIN_X - 130, y: sigLineY }, end: { x: PAGE_W - MARGIN_X, y: sigLineY }, thickness: 0.7, color: INK_2 });

  // 11. From
  const fromText = `From ${sample.preparedBy.name}  ·  ${sample.preparedBy.contactEmail}  ·  ${sample.preparedBy.contactPhone}`;
  const fromW = helv.widthOfTextAtSize(fromText, 9);
  page.drawText(fromText, { x: PAGE_W - MARGIN_X - fromW, y: MARGIN_BOTTOM + 14, size: 9, font: helv, color: INK_SOFT });

  // 12. Footer
  const footerY = MARGIN_BOTTOM - 16;
  page.drawLine({ start: { x: MARGIN_X, y: footerY + 10 }, end: { x: PAGE_W - MARGIN_X, y: footerY + 10 }, thickness: 0.5, color: HAIRLINE });
  page.drawText('TidySuite', { x: MARGIN_X, y: footerY, size: 9, font: helvBold, color: PRIMARY });
  page.drawText('  ·  tidyhq.app', { x: MARGIN_X + 30, y: footerY, size: 9, font: helv, color: INK_SOFT });
  const rightFoot = `Proposal  ·  ${sample.proposalDate}`;
  const rfW = helv.widthOfTextAtSize(rightFoot, 9);
  page.drawText(rightFoot, { x: PAGE_W - MARGIN_X - rfW, y: footerY, size: 9, font: helv, color: INK_SOFT });

  return doc.save();
}

const out = join(__dirname, '..', '..', 'tmp', 'sample-bid-v3-hardcap.pdf');
mkdirSync(dirname(out), { recursive: true });
const bytes = await build();
writeFileSync(out, bytes);
console.log(`Wrote ${bytes.length} bytes to ${out} (${sample.lineItems.length} line items, monthly $${(sample.monthlyCents/100).toLocaleString()})`);
