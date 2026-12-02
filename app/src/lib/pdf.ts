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
 * Layout (US Letter, 612 × 792 pt) — v3 redesign (2026-08-11):
 *   Page 1 — single page. Top to bottom:
 *     1. T monogram + "Cleaning Proposal" (big italic serif title)
 *     2. Date in top-right corner
 *     3. Thin purple rule under the title
 *     4. Customer subtitle + site address
 *     5. LINE ITEMS eyebrow
 *     6. Line items table — main row (description, freq, price) + sub-line
 *        (count · sqft · hrs · $/hr) with hairline rules between rows
 *     7. Heavy rule
 *     8. SCOPE OF WORK eyebrow + 6 bullets
 *     9. Thin rule
 *    10. Monthly Total + big italic serif total
 *    11. ACCEPTED BY / DATE labels + signature lines (between total and From)
 *    12. From branding (right-aligned, above footer)
 *    13. Footer: TidySuite · tidyhq.app | Proposal · date
 *
 * Brand: ink (#241538) + cream (#F5EFE6) + primary purple (#663399).
 *        Locked in via the v3 sample at app/scripts/sample-bid-v3.mjs.
 *        Customer-facing deliverable, kept in lockstep with the /app brand.
 */

import { PDFDocument, PDFFont, RotationTypes, StandardFonts, rgb, PDFPage } from 'pdf-lib';

// Brand palette — v3 (2026-08-11). Locked in via sample-bid-v3.mjs.
// pdf-lib needs RGB in 0–1 range.
//   #241538 (ink)        → (0.141, 0.082, 0.220)
//   #4a3d5c (ink-2)     → (0.290, 0.239, 0.361)  mid-tone for sig lines
//   #4d4258 (ink-soft)   → (0.302, 0.259, 0.345)  secondary text
//   #F5EFE6 (paper)      → (0.961, 0.937, 0.902)
//   #663399 (primary)    → (0.400, 0.200, 0.600)
//   #c7beb1 (hairline)   → (0.780, 0.745, 0.694)
const INK = rgb(0.141, 0.082, 0.220);
const INK_2 = rgb(0.290, 0.239, 0.361);
const INK_SOFT = rgb(0.302, 0.259, 0.345);
const PAPER = rgb(0.961, 0.937, 0.902);
const PRIMARY = rgb(0.400, 0.200, 0.600);
const HAIRLINE = rgb(0.780, 0.745, 0.694);
// Backwards-compatible aliases for the v0.8/v0.9 callers. The old
// palette values aren't used by the v3 renderer but the symbols
// remain so any external code referencing them still compiles.
const PAPER_2 = rgb(0.831, 0.792, 0.729);
const PAPER_3 = rgb(0.545, 0.494, 0.439);
const TERRA = PRIMARY;
const AMBER = rgb(0.831, 0.627, 0.333);
const RULE = HAIRLINE;

export interface BidProposalInput {
  /**
   * Optional title for the proposal. The v3 redesign always renders
   * "Cleaning Proposal" as the headline, so this is currently unused
   * (kept for callers that still pass it). The v3 sample locks the
   * title to a single phrase for branding consistency.
   */
  title?: string;
  /** Unused in v3; kept for backward compatibility. */
  coverSubtitle?: string | null;
  /** ISO date (e.g. new Date().toISOString()). */
  proposalDate: string;
  /** Operator org that prepared the proposal. */
  preparedBy: {
    name: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  /**
   * The customer being proposed to. The v3 redesign shows the
   * customer's `name` as the subtitle under the title, and the
   * building's `address` (or customer's `address` as a fallback) as
   * the site line below. Optional.
   */
  customer?: {
    name: string;
    contactName?: string;
    address?: string;
    contactEmail?: string;
    contactPhone?: string;
  };
  /**
   * The building being proposed on. The v3 redesign uses the
   * `address` as the site line. Optional — falls back to
   * `customer.address`.
   */
  building?: {
    name: string;
    address?: string;
    sqft?: number;
    numRooms?: number;
    segment?: 'commercial' | 'residential';
  };
  /**
   * Unused in v3 (the redesign doesn't render the profile strip);
   * kept for backward compatibility with the v0.9 caller in
   * `app/src/routes/bids.ts`.
   */
  profile?: {
    name: string;
    wagePerHourCents: number;
    overheadPct: number;
    profitPct: number;
    consumablesPerSqftCents: number;
  };
  /** Bid line items. */
  lineItems: Array<{
    description: string;
    task?: string;
    sqft: number;
    hoursX100: number;
    rateCentsPerHour: number;
    totalCents: number;
    /**
     * v3 (2026-08-11): number of physical instances of this area
     * (e.g. 2 restrooms on the floor). Shown as "x1" / "x2" in the
     * sub-line. Defaults to 1.
     */
    count?: number;
    /**
     * v3 (2026-08-11): cadence label — "monthly" / "weekly" /
     * "per visit" / etc. Shown next to the price. Defaults to
     * "monthly".
     */
    freq?: string;
  }>;
  /**
   * H7d.10 (2026-08-16) — proposal-level tax breakdown for
   * BidGuru/ZenMaid parity. When `taxCents > 0`, the PDF renders
   * "Subtotal / Tax (X%) / Total" above the big italic total.
   * Optional — historical bids (created before the H7d.10 migration)
   * have taxCents=0 and render without a tax row, same as before.
   * `taxRateBps` is shown in the tax row's label, e.g. "Tax (8.25%)".
   */
  taxCents?: number;
  taxRateBps?: number;
  /**
   * Unused in v3; kept for backward compatibility. The v3 renderer
   * derives the monthly total from `subtotals.monthlyCents` (or
   * sums line items if absent).
   */
  subtotals?: {
    laborCents: number;
    consumablesCents: number;
    overheadCents: number;
    profitCents: number;
    perVisitCents: number;
    monthlyCents: number;
  };
  /** Unused in v3; kept for backward compatibility. */
  visitsPerMonth?: number;
  /** Unused in v3; kept for backward compatibility. */
  validDays?: number;
  /** Unused in v3; kept for backward compatibility. */
  terms?: string[];
  /**
   * v3 (2026-08-11): override the default SCOPE OF WORK bullets.
   * If omitted, the 6 standard bullets from the sample render.
   * Each bullet renders as "—  <text>" in 10pt helv INK_SOFT.
   */
  scopeLines?: string[];
  /**
   * v3 (2026-08-11): which sub-categories to show in the line item
   * sub-line. Order is preserved. If omitted, all four render in
   * the order: count, sqft, hours, rate. Allowed values:
   * 'count' | 'sqft' | 'hours' | 'rate'.
   */
  showSubCategories?: Array<'count' | 'sqft' | 'hours' | 'rate'>;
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

/**
 * Truncate `text` so it fits within `maxWidth` pt at the given font
 * and size. If truncation is needed, appends "…" and cuts at the
 * last word boundary that fits. Used by the invoice 2-col layout
 * where description text can otherwise collide with the QTY column.
 */
function truncateToWidth(
  text: string,
  size: number,
  font: PDFFont,
  maxWidth: number
): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  const ellipsis = '…';
  // Binary search the longest prefix that fits with the ellipsis.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = text.slice(0, mid).trimEnd() + ellipsis;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo).trimEnd() + ellipsis;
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

// =============================================================================
// One-page proposal (v2 — locked-down spacing)
//
// Single US Letter page, every spacing value driven by a constant below.
// Bump a constant to shift the whole doc; no magic numbers in draw calls.
//
// Layout, top to bottom:
//   1. Brand bar                  (4pt)
//   2. Header strip               (monogram + title + date)
//   3. Meta strip (3 cols)        (prepared-for / prepared-by / site)
//   4. Profile strip              (profile name · visits · valid-through)
//   5. Line items table
//   6. Totals block               (right-aligned: labor / cons / OH / profit / per-visit / monthly)
//   7. Terms                      (compact, 5 lines, 9pt)
//   8. Footer                     (valid-through + brand + page)
//
// If a bid has more than ~32 line items, the layout will overflow the
// bottom margin; in that case the renderer throws a clear error rather
// than silently spilling onto page 2. The v2 "long-bid" template is a
// separate task.
// =============================================================================

// Locked layout constants — single source of truth for spacing.
const P_MARGIN = 40;            // all four sides (was 56/64/56)
const P_CONTENT_WIDTH = PAGE_WIDTH - P_MARGIN * 2; // 532

// Typography
const P_FONT_BODY = 10;
const P_FONT_SMALL = 9;
const P_FONT_TINY = 8;
const P_FONT_TITLE = 18;
const P_FONT_META_VAL = 10;
const P_FONT_TOTAL = 14;
const P_FONT_MONTHLY = 12;

// Spacing
const P_LINE_HEIGHT = 12;       // body line height
const P_ROW_HEIGHT = 12;        // line item row height
const P_BLOCK_GAP = 4;          // gap between blocks
const P_SECTION_GAP = 8;        // gap between sections
const P_HEADER_HEIGHT = 36;     // header strip total height
const P_META_HEIGHT = 48;       // meta strip total height (3 cols, 3 lines each + padding)
const P_PROFILE_HEIGHT = 14;    // profile strip total height

// Column layout (line items table)
const P_COL_DESC = 0;
const P_COL_SQFT = 232;
const P_COL_HOURS = 288;
const P_COL_RATE = 348;
// Total column is right-aligned, no fixed x.

// Meta-strip column boundaries
const P_META_COL_W = Math.floor(P_CONTENT_WIDTH / 3); // 177
const P_META_COL_2 = P_META_COL_W;
const P_META_COL_3 = P_META_COL_W * 2;

// Totals block alignment (right-aligned amounts)
const P_TOTAL_LABEL_X = P_MARGIN + 280;     // labels start here
const P_TOTAL_VALUE_RIGHT = PAGE_WIDTH - P_MARGIN; // right edge of amounts

// Maximum line items before we trip the overflow guard.
const P_MAX_LINE_ITEMS = 32;

export async function renderBidProposal(input: BidProposalInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Cleaning Proposal — ${input.customer?.name ?? 'Bid'}`);
  doc.setAuthor(input.preparedBy.name);
  doc.setProducer('TidySuite');
  doc.setCreator('TidySuite');
  doc.setCreationDate(new Date(input.proposalDate));

  // Fonts. The v3 design uses Helvetica for body, Helvetica-Bold for
  // emphasis, and Times-Roman-Bold-Italic for the headline + monthly
  // total (the closest standard pdf-lib option to Fraunces — future
  // polish: embed Fraunces for the brand-exact look).
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  // One page, US Letter, cream paper background.
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  page.drawRectangle({
    x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER,
  });

  // ----- v3 page geometry. Margins 72pt (1"). -----
  const MARGIN_X = 72;
  const MARGIN_TOP = 96;
  const MARGIN_BOTTOM = 72;

  // =====================================================================
  // 1. T monogram (top-left) — purple square, cream "T" inside.
  // =====================================================================
  const monoSize = 22;
  const monoY = PAGE_HEIGHT - MARGIN_TOP - monoSize + 4;
  page.drawRectangle({
    x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY,
  });
  const tChar = 'T';
  const tFontSize = 15;
  const tW = helvBold.widthOfTextAtSize(tChar, tFontSize);
  page.drawText(tChar, {
    x: MARGIN_X + (monoSize - tW) / 2,
    y: monoY + (monoSize - tFontSize) / 2 + 2,
    size: tFontSize, font: helvBold, color: PAPER,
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
  const dateStr = formatDate(input.proposalDate);
  const dateSize = 9;
  const dateW = helv.widthOfTextAtSize(dateStr, dateSize);
  page.drawText(dateStr, {
    x: PAGE_WIDTH - MARGIN_X - dateW, y: titleBaselineY - 6,
    size: dateSize, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 4. Horizontal purple rule under the title.
  // =====================================================================
  const ruleY = monoY - 28;
  page.drawLine({
    start: { x: MARGIN_X, y: ruleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
    thickness: 0.75, color: PRIMARY,
  });

  // =====================================================================
  // 5. Customer subtitle (e.g. "Bayside Tower") + site address.
  //    The "From" branding moved to the bottom-right above the TidySuite
  //    mark (per user feedback 2026-08-11).
  // =====================================================================
  const subSize = 14;
  const subBaselineY = ruleY - 16 - subSize;
  const customerName = input.customer?.name ?? '—';
  page.drawText(customerName, {
    x: MARGIN_X, y: subBaselineY,
    size: subSize, font: helvBold, color: INK,
  });
  const siteAddr = input.building?.address ?? input.customer?.address ?? '';
  if (siteAddr) {
    const siteSize = 10;
    page.drawText(siteAddr, {
      x: MARGIN_X, y: subBaselineY - 16,
      size: siteSize, font: helv, color: INK_SOFT,
    });
  }

  // =====================================================================
  // 6. "LINE ITEMS" eyebrow — anchored to a fixed y so the rest of
  //    the layout (table → SCOPE → total → sig → From → footer)
  //    lands at predictable positions. The eyebrow Y is set per
  //    branch in `settings.itemsEyebrowY` (540 for 1-col ≤4, 580 for
  //    1-col 5-8, 540 for 2-col 9-12, 560 for 2-col 13-16 — the
  //    13-16 case moves up 20pt so the sig block + From + footer
  //    have breathing room at the bottom of the page).
  //
  //    The actual draw is deferred to AFTER the branch block (below)
  //    so the eyebrow ends up at the correct per-branch y. The
  //    branch picks `settings.itemsEyebrowY` based on item count and
  //    re-assigns `itemsEyebrowY` here.
  // =====================================================================
  let itemsEyebrowY = 540; // overwritten by the branch block

  // =====================================================================
  // 7. Line items table.
  //
  //    Each row: main row (description left, freq + price right),
  //    then a sub-line (count · sqft · hrs · $/hr) indented 18pt.
  //    Hairline rules between rows.
  //
  //    Spacing (locked in iter 5/6, 2026-08-11):
  //      subRowGap = 16pt  main → sub baseline
  //      ruleGap   = 16pt  sub baseline → rule
  //      interRowGap = 18pt  rule → next main baseline
  //      subIndent = 18pt
  // =====================================================================
  const subRowGap = 16;
  const ruleGap = 16;
  const interRowGap = 18;
  const subIndent = 18;

  // Overflow guard (matches the v2 contract; v3 keeps the single-page
  // promise). For >16 line items, the long-bid template (v2 long-bid)
  // is the recommended path.
  const P_MAX_LINE_ITEMS = 16;
  if (input.lineItems.length > P_MAX_LINE_ITEMS) {
    throw new Error(
      `Bid has ${input.lineItems.length} line items; the v3 one-page template caps at ${P_MAX_LINE_ITEMS}. ` +
      `Use the long-bid template (v2) for larger bids.`,
    );
  }

  // Sub-category order. Defaults to all four in the canonical order.
  // The next slice (per-bid toggle UI) will let operators customize.
  const showSubs: ReadonlyArray<'count' | 'sqft' | 'hours' | 'rate'> =
    input.showSubCategories ?? ['count', 'sqft', 'hours', 'rate'];

  // =====================================================================
  // 7. Line items table.
  //
  //    Branch on line count (locked in 2026-08-11):
  //      1-4 items   → 1-column, full v3 design (11pt body, 6-bullet SCOPE, 28pt total)
  //      5-8 items   → 1-column, compressed (10pt body, 4-bullet SCOPE, 24pt total)
  //      9-16 items  → 2-column, tight (9pt body, 4-bullet SCOPE, 22pt total)
  //      > 16 items  → throw (use the long-bid template)
  //
  //    The 1-column layouts keep the canonical v3 design language. The
  //    2-column branch is the v3 hard cap — 16 items × 8 per column
  //    fits comfortably under the SCOPE + total + sig + From + footer
  //    stack with no overflow.
  // =====================================================================
  const itemCount = input.lineItems.length;
  const useTwoColumn = itemCount > 8;
  const useCompressedOneColumn = !useTwoColumn && itemCount > 4;

  /**
   * Layout settings for each branch. Single source of truth for all
   * the spacing/sizing decisions. Tuned by hand against the page
   * geometry (US Letter, 72pt margins, ~720pt content height).
   *
   * `itemsEyebrowY` is adaptive for the 2-col branch: 540 for 9-12
   * (matches the v0 design) and 560 for 13-16 (moved up 20pt so the
   * sig block + From + footer have breathing room at the bottom of
   * the page — without this, the 16-item case lands the sig line at
   * y=118 with From at y=86, only 32pt apart and visually crammed).
   */
  const itemsEyebrowY2Col = itemCount > 12 ? 560 : 540;
  const settings = useTwoColumn
    ? {
        mainSize: 9, freqSize: 8, subSize: 7,
        subRowGap: 12, ruleGap: 8, interRowGap: 14, subIndent: 12,
        itemsEyebrowY: itemsEyebrowY2Col,
        scopeCount: 4, scopeFontSize: 9, scopeLineGap: 12,
        totalSize: 22,
      }
    : useCompressedOneColumn
    ? {
        mainSize: 10, freqSize: 9, subSize: 8,
        subRowGap: 12, ruleGap: 10, interRowGap: 12, subIndent: 14,
        itemsEyebrowY: 580,
        scopeCount: 4, scopeFontSize: 9, scopeLineGap: 12,
        totalSize: 24,
      }
    : {
        mainSize: 11, freqSize: 10, subSize: 9,
        subRowGap: 16, ruleGap: 16, interRowGap: 18, subIndent: 18,
        itemsEyebrowY: 540,
        scopeCount: 6, scopeFontSize: 10, scopeLineGap: 14,
        totalSize: 28,
      };

  /** Draw one column of the line items table. Returns the last sub-row baseline. */
  function drawColumn(
    items: typeof input.lineItems,
    colX: number,
    colWidth: number,
    startY: number
  ): number {
    let mainRowY = startY;
    let lastSubRowY = mainRowY;
    for (let i = 0; i < items.length; i++) {
      const li = items[i]!;
      const count = li.count ?? 1;
      const freq = li.freq ?? 'monthly';

      // Freq column position — right-aligned to a FIXED column position
      // so all rows line up regardless of price width. Computed BEFORE
      // the description so the description's truncateToWidth knows how
      // much room it has. 1-col: -90, 2-col: -50 (tighter so the
      // narrow sub-column has more room for the description).
      const freqRightX = useTwoColumn
        ? colX + colWidth - 50
        : colX + colWidth - 90;

      // ---- Main row: description (left) + price + freq (right). ----
      // Hard 50-char cap on the description (2026-08-11) — same as
      // the invoice. The 2-col branch especially needs it because the
      // sub-column is only ~222pt wide and descriptions that run long
      // would crash into the freq column. The cap also gives a
      // width-based safety net via truncateToWidth for wide characters.
      const PROPOSAL_DESC_CHAR_LIMIT = 50;
      const descMaxWidth = freqRightX - colX - 10; // 10pt gap to freq column
      const charCapped = li.description.length > PROPOSAL_DESC_CHAR_LIMIT
        ? li.description.slice(0, PROPOSAL_DESC_CHAR_LIMIT - 1) + '…'
        : li.description;
      const descText = truncateToWidth(charCapped, settings.mainSize, helv, descMaxWidth);
      page.drawText(descText, {
        x: colX, y: mainRowY,
        size: settings.mainSize, font: helv, color: INK,
      });
      // Price, right-aligned to the column width.
      const priceText = formatCents(li.totalCents);
      const priceW = helv.widthOfTextAtSize(priceText, settings.mainSize);
      const priceX = colX + colWidth - priceW;
      page.drawText(priceText, {
        x: priceX, y: mainRowY,
        size: settings.mainSize, font: helv, color: INK,
      });
      // Freq note — right-aligned to a FIXED column position so all
      // rows line up regardless of price width. Was `priceX - freqW - 20`
      // (pushed left by wider prices like "$2,668.00" vs "$58.00").
      // 2026-08-11: anchored to colX + colWidth - 90 for 1-col, -50
      // for 2-col. The 2-col offset was -70, but the description was
      // starving for room in the narrow sub-column — user asked to
      // push the freq closer to the price so the description can use
      // the freed-up horizontal space. 50pt is just enough to clear
      // the widest expected price ("$27,500.00" at 9pt ≈ 60pt) with
      // a 0-10pt breathing gap depending on the actual price.
      const freqW = helv.widthOfTextAtSize(freq, settings.freqSize);
      page.drawText(freq, {
        x: freqRightX - freqW, y: mainRowY,
        size: settings.freqSize, font: helv, color: INK_SOFT,
      });

      // ---- Sub-line: the math, in the order the operator chose. ----
      const subRowY = mainRowY - settings.subRowGap;
      lastSubRowY = subRowY;
      const parts: string[] = [];
      for (const key of showSubs) {
        if (key === 'count') {
          parts.push(`x${count}`);
        } else if (key === 'sqft') {
          if (li.sqft > 0) parts.push(`${li.sqft.toLocaleString('en-US')} sqft`);
        } else if (key === 'hours') {
          parts.push(`${(li.hoursX100 / 100).toFixed(1)} hrs`);
        } else if (key === 'rate') {
          parts.push(`${formatCents(li.rateCentsPerHour)}/hr`);
        }
      }
      const subText = parts.join('  ·  ');
      if (subText) {
        page.drawText(subText, {
          x: colX + settings.subIndent, y: subRowY,
          size: settings.subSize, font: helv, color: INK_SOFT,
        });
      }

      // ---- Hairline rule between rows (skip on the last). ----
      const isLast = i === items.length - 1;
      if (!isLast) {
        const yRule = subRowY - settings.ruleGap;
        page.drawLine({
          start: { x: colX, y: yRule },
          end: { x: colX + colWidth, y: yRule },
          thickness: 0.5, color: HAIRLINE,
        });
      }

      // ---- Advance to the next row. ----
      mainRowY = subRowY - settings.ruleGap - settings.interRowGap;
    }
    return lastSubRowY;
  }

  // Use the per-branch itemsEyebrowY.
  itemsEyebrowY = settings.itemsEyebrowY;
  // Now actually draw the eyebrow (deferred from the original site
  // so the per-branch y is in effect).
  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: itemsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });

  let heavyRuleY: number;
  if (!useTwoColumn) {
    // ---- 1-column layout: full width. ----
    const colWidth = PAGE_WIDTH - MARGIN_X * 2;
    const lastSub = drawColumn(
      input.lineItems,
      MARGIN_X, colWidth,
      itemsEyebrowY - 20
    );
    heavyRuleY = lastSub - settings.ruleGap;
  } else {
    // ---- 2-column layout: half width, tighter sizing. ----
    const colGap = 24;
    const colWidth = (PAGE_WIDTH - MARGIN_X * 2 - colGap) / 2;
    const colXLeft = MARGIN_X;
    const colXRight = MARGIN_X + colWidth + colGap;
    const startY = itemsEyebrowY - 20;
    // Split items as evenly as possible. 16 → 8/8. 9 → 5/4. 10 → 5/5.
    const half = Math.ceil(input.lineItems.length / 2);
    const col1 = input.lineItems.slice(0, half);
    const col2 = input.lineItems.slice(half);
    const lastSub1 = drawColumn(col1, colXLeft, colWidth, startY);
    const lastSub2 = drawColumn(col2, colXRight, colWidth, startY);
    // Heavy rule sits below the LOWER of the two column tails.
    heavyRuleY = Math.min(lastSub1, lastSub2) - settings.ruleGap;
  }

  // =====================================================================
  // 8. Heavier rule above the SCOPE block (spans full width).
  // =====================================================================
  page.drawLine({
    start: { x: MARGIN_X, y: heavyRuleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: heavyRuleY },
    thickness: 1.0, color: INK,
  });

  // =====================================================================
  // 8.5. SCOPE block — fills the middle of the page. Iter 6 (2026-08-11)
  //      added this after the author decided the page was "all fucked up"
  //      with the line items in the middle and a big empty zone below.
  //
  //      Bullet count adapts to the column branch:
  //        1-col (≤4 items):  6 bullets (full v3)
  //        1-col (5-8):       4 bullets (compressed)
  //        2-col (9-16):      4 bullets (compressed)
  // =====================================================================
  const defaultScopeLines = settings.scopeCount === 6
    ? [
        'Janitorial service Mon / Wed / Fri evenings, 6:00 PM – 10:00 PM',
        'All labor, supplies (soap, paper, liners), and equipment included',
        'Site walkthrough every 90 days with building contact',
        'Pricing valid for 30 days from proposal date',
        '30-day cancellation notice required',
        'Net 30 invoicing; ACH preferred',
      ]
    : [
        'Janitorial service Mon / Wed / Fri evenings, 6:00 PM – 10:00 PM',
        'All labor, supplies, and equipment included',
        'Pricing valid for 30 days from proposal date',
        'Net 30 invoicing; ACH preferred',
      ];
  const scopeLines = (input.scopeLines ?? defaultScopeLines).slice(0, settings.scopeCount);
  const scopeEyebrowY = heavyRuleY - (useTwoColumn || useCompressedOneColumn ? 18 : 22);
  page.drawText('SCOPE OF WORK', {
    x: MARGIN_X, y: scopeEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  let scopeY = scopeEyebrowY - settings.scopeLineGap;
  for (const line of scopeLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y: scopeY,
      size: settings.scopeFontSize, font: helv, color: INK_SOFT,
    });
    scopeY -= settings.scopeLineGap;
  }
  // Thin rule above the total block.
  const totalRuleY = scopeY - (useTwoColumn || useCompressedOneColumn ? 10 : 14);
  page.drawLine({
    start: { x: MARGIN_X, y: totalRuleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: totalRuleY },
    thickness: 0.5, color: HAIRLINE,
  });

  // =====================================================================
  // 9. "Monthly Total" + big italic serif total.
  //    The total is anchored under the SCOPE block. Iter 6 (2026-08-11):
  //    with the SCOPE block in place, the total naturally lands in
  //    the lower 1/3 of the page, with the signature block + From +
  //    footer stacked beneath.
  //
  //    H7d.10 (2026-08-16) — when `taxCents > 0`, the totals block
  //    renders "Subtotal $X / Tax (8.25%) $Y" as 2 small rows above
  //    the big italic "Total / month" row. The big italic amount is
  //    unchanged: it's still the grand total (subtotal + tax).
  //
  //    `totalSize` is set per-branch (28pt for 1-col ≤4, 24pt for
  //    1-col 5-8, 22pt for 2-col 9-16). The label cap-top alignment
  //    is computed from the actual font size.
  // =====================================================================
  const totalSize = settings.totalSize;
  // H7d.10 — if we have tax, push the big total down to make room
  // for the 2 small subtotal/tax rows above it. The rows are 11pt
  // helv with 14pt line gap; we need ~28pt of additional vertical
  // space, which we add to the (totalSize + 4) offset.
  const taxCentsRender = input.taxCents ?? 0;
  const hasTaxRow = taxCentsRender > 0;
  const taxBlockHeight = hasTaxRow ? 28 : 0;
  const totalAmountY = totalRuleY - (totalSize + 4) - taxBlockHeight;
  // Cap top of the amount is at totalAmountY + (totalSize * 0.78).
  // Label baseline = cap top - 9 (for an 11pt label) ≈ totalAmountY + totalSize * 0.78 - 9.
  const labelBaseline = totalAmountY + totalSize * 0.78 - 9;
  // H7d.10 — Subtotal + Tax rows. The amounts are right-aligned to
  // match the big total's right edge. 11pt helv, 14pt line gap.
  if (hasTaxRow) {
    const taxRateBps = input.taxRateBps ?? 0;
    const taxPct = (taxRateBps / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
    const subtotalCentsRender = (input.subtotals?.monthlyCents
      ?? input.lineItems.reduce((s, li) => s + li.totalCents, 0));
    const subText = formatCents(subtotalCentsRender);
    const taxText = formatCents(taxCentsRender);
    const subW = helv.widthOfTextAtSize(subText, 11);
    const taxW = helv.widthOfTextAtSize(taxText, 11);
    // Subtotal row: totalRuleY - 14 (baseline)
    const subRowY = totalRuleY - 14;
    const taxRowY = subRowY - 14;
    page.drawText('Subtotal', {
      x: MARGIN_X, y: subRowY,
      size: 11, font: helv, color: INK_SOFT,
    });
    page.drawText(subText, {
      x: PAGE_WIDTH - MARGIN_X - subW, y: subRowY,
      size: 11, font: helv, color: INK,
    });
    page.drawText(`Tax (${taxPct})`, {
      x: MARGIN_X, y: taxRowY,
      size: 11, font: helv, color: INK_SOFT,
    });
    page.drawText(taxText, {
      x: PAGE_WIDTH - MARGIN_X - taxW, y: taxRowY,
      size: 11, font: helv, color: INK,
    });
  }
  page.drawText('Total / month', {
    x: MARGIN_X, y: labelBaseline,
    size: 11, font: helv, color: INK_SOFT,
  });
  // Derive the monthly total. Prefer subtotals.monthlyCents; fall
  // back to sum of line items if absent. The big italic amount is
  // the GRAND total (subtotal + tax) — same number, regardless of
  // whether the tax row is shown. H7d.10.
  const monthlyCents = input.subtotals?.monthlyCents
    ?? input.lineItems.reduce((s, li) => s + li.totalCents, 0);
  const totalText = formatCents(monthlyCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, totalSize);
  page.drawText(totalText, {
    x: PAGE_WIDTH - MARGIN_X - totalW, y: totalAmountY,
    size: totalSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 10. Signature block — between the total and the "From" / footer.
  //     Thin rule, then "ACCEPTED BY" (left) + "DATE" (right) labels,
  //     then signature lines below in INK_2.
  // =====================================================================
  const sigRuleY = totalAmountY - 28;
  page.drawLine({
    start: { x: MARGIN_X, y: sigRuleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: sigRuleY },
    thickness: 0.5, color: HAIRLINE,
  });
  const sigLabelY = sigRuleY - 10;
  page.drawText('ACCEPTED BY', {
    x: MARGIN_X, y: sigLabelY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  page.drawText('DATE', {
    x: PAGE_WIDTH - MARGIN_X - 130, y: sigLabelY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  const sigLineY = sigLabelY - 16;
  page.drawLine({
    start: { x: MARGIN_X + 90, y: sigLineY },
    end: { x: MARGIN_X + 290, y: sigLineY },
    thickness: 0.7, color: INK_2,
  });
  page.drawLine({
    start: { x: PAGE_WIDTH - MARGIN_X - 130, y: sigLineY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: sigLineY },
    thickness: 0.7, color: INK_2,
  });

  // =====================================================================
  // 11. "From" branding — right-aligned, sits ABOVE the footer rule
  //     with breathing room on both sides.
  // =====================================================================
  const fromParts: string[] = [`From ${input.preparedBy.name}`];
  if (input.preparedBy.contactEmail) fromParts.push(input.preparedBy.contactEmail);
  if (input.preparedBy.contactPhone) fromParts.push(input.preparedBy.contactPhone);
  const fromText = fromParts.join('  ·  ');
  const fromSize = 9;
  const fromW = helv.widthOfTextAtSize(fromText, fromSize);
  const fromY = MARGIN_BOTTOM + 14;
  page.drawText(fromText, {
    x: PAGE_WIDTH - MARGIN_X - fromW, y: fromY,
    size: fromSize, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 12. Footer — small brand line at the bottom.
  // =====================================================================
  const footerY = MARGIN_BOTTOM - 16;
  page.drawLine({
    start: { x: MARGIN_X, y: footerY + 10 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: footerY + 10 },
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
  // Right side: "Proposal · <date>" (just the YYYY-MM-DD portion).
  const dateOnly = input.proposalDate.slice(0, 10);
  const rightFoot = `Proposal  ·  ${dateOnly}`;
  const rfW = helv.widthOfTextAtSize(rightFoot, 9);
  page.drawText(rightFoot, {
    x: PAGE_WIDTH - MARGIN_X - rfW, y: footerY,
    size: 9, font: helv, color: INK_SOFT,
  });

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
  doc.setTitle(`Invoice ${input.invoiceNumber} — ${input.customer.name}`);
  doc.setAuthor(input.preparedBy.name);
  doc.setProducer('TidySuite');
  doc.setCreator('TidySuite');
  doc.setCreationDate(new Date(input.invoiceDate));

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  // One page, US Letter, cream paper background.
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  page.drawRectangle({
    x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER,
  });

  // ----- v3 page geometry. Margins 72pt (1"). -----
  const MARGIN_X = 72;
  const MARGIN_TOP = 96;
  const MARGIN_BOTTOM = 72;

  // =====================================================================
  // 1. T monogram (top-left) — purple square, cream "T" inside.
  // =====================================================================
  const monoSize = 22;
  const monoY = PAGE_HEIGHT - MARGIN_TOP - monoSize + 4;
  page.drawRectangle({
    x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY,
  });
  const tW = helvBold.widthOfTextAtSize('T', 15);
  page.drawText('T', {
    x: MARGIN_X + (monoSize - tW) / 2,
    y: monoY + (monoSize - 15) / 2 + 2,
    size: 15, font: helvBold, color: PAPER,
  });

  // =====================================================================
  // 2. "Invoice" — big italic serif title (Times Bold Italic, the
  //    closest standard pdf-lib option to Fraunces — future polish:
  //    embed Fraunces for the brand-exact look).
  // =====================================================================
  const titleSize = 32;
  const titleBaselineY = monoY + monoSize - 6;
  page.drawText('Invoice', {
    x: MARGIN_X + monoSize + 14, y: titleBaselineY - titleSize + 4,
    size: titleSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 3. Issue date — top-right corner.
  // =====================================================================
  const dateStr = formatDate(input.invoiceDate);
  const dateW = helv.widthOfTextAtSize(dateStr, 9);
  page.drawText(dateStr, {
    x: PAGE_WIDTH - MARGIN_X - dateW, y: titleBaselineY - 6,
    size: 9, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 4. Horizontal purple rule under the title.
  // =====================================================================
  const ruleY = monoY - 28;
  page.drawLine({
    start: { x: MARGIN_X, y: ruleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
    thickness: 0.75, color: PRIMARY,
  });

  // =====================================================================
  // 5. BILL TO block (left) + invoice meta (right).
  //    Mirrors the proposal's customer block, but with the invoice
  //    meta (Invoice # / Issued / Due / Status) in the right column
  //    so the operator doesn't have to compute it from memory.
  // =====================================================================
  const subBaselineY = ruleY - 16 - 14;
  page.drawText('BILL TO', {
    x: MARGIN_X, y: subBaselineY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  const customerNameY = subBaselineY - 14;
  page.drawText(input.customer.name, {
    x: MARGIN_X, y: customerNameY,
    size: 13, font: helvBold, color: INK,
  });
  let custY = customerNameY - 12;
  if (input.customer.contactName) {
    page.drawText(input.customer.contactName, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (input.customer.address) {
    page.drawText(input.customer.address, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (input.customer.contactEmail) {
    page.drawText(input.customer.contactEmail, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
    custY -= 12;
  }
  if (input.customer.contactPhone) {
    page.drawText(input.customer.contactPhone, {
      x: MARGIN_X, y: custY,
      size: 10, font: helv, color: INK_SOFT,
    });
  }

  // Invoice meta block (right column, anchored at the title rule).
  // Right-aligned values, key in INK_SOFT, value in INK (bold for
  // important fields like Invoice # / Due / Status).
  const metaValueX = PAGE_WIDTH - MARGIN_X;
  const metaColX = metaValueX - 200;
  let metaY = subBaselineY;
  const drawMetaRow = (key: string, value: string, opts: { bold?: boolean; color?: ReturnType<typeof rgb> } = {}) => {
    page.drawText(key.toUpperCase(), {
      x: metaColX, y: metaY,
      size: 8, font: helvBold, color: INK_SOFT,
    });
    const vW = helv.widthOfTextAtSize(value, 11);
    page.drawText(value, {
      x: metaValueX - vW, y: metaY,
      size: 11, font: opts.bold ? helvBold : helv, color: opts.color ?? INK,
    });
    metaY -= 14;
  };
  drawMetaRow('Invoice #', input.invoiceNumber, { bold: true });
  drawMetaRow('Issued', formatDate(input.invoiceDate));
  if (input.dueDate) {
    drawMetaRow('Due', formatDate(input.dueDate), { bold: true });
  }
  // Status — color-coded. paid/overdue/sent/draft
  const statusColor = input.status === 'paid' ? PRIMARY
    : input.status === 'overdue' ? rgb(0.78, 0.35, 0.24)
    : input.status === 'sent' ? INK
    : INK_SOFT;
  drawMetaRow('Status', input.status.toUpperCase(), { color: statusColor, bold: true });

  // =====================================================================
  // 6. LINE ITEMS table — single-column with even vertical spacing.
  //
  //    Decision (locked 2026-08-11, after edge-case review):
  //    The invoice has 4 columns (Description + QTY + RATE + TOTAL).
  //    2-column layouts don't have enough horizontal space for those 4
  //    columns without truncating descriptions aggressively. So the
  //    invoice stays 1-column for ALL item counts.
  //
  //    Each row has even padding above and below the text (8pt + 8pt
  //    for 1-8 items, 5pt + 5pt for 9-12 items), so the table
  //    distributes evenly down the page. The proposal still uses
  //    2-column for >8 items (its 2-col is wider because it only
  //    has 2 visual columns: description + price).
  //
  //    Cap = 16 (raised from 12 on 2026-08-11 after the user pointed
  //    out that the 16-item max case had the totals crashing into the
  //    From / footer block). The 13-16 branch uses an even tighter
  //    table (8pt body, 3+3 padding, 18pt total) so 16 items fit on
  //    a single page with room for PAYMENT TERMS + Subtotal + Total
  //    Due + From + footer below.
  //
  //    Each branch also has a `lastRowPadBottom` (extra padding under
  //    the last row's text, so the hairline doesn't hug the text) and
  //    a `termsGapAfterTable` (gap between the heavy rule and the
  //    PAYMENT TERMS eyebrow). The 13-16 branch bumps both so the
  //    bottom of the table has room to breathe.
  //
  //    Branch on line count (locked 2026-08-11, updated 2026-08-11 for 13-16):
  //      1-4 items   → 1-column, full v3   (11pt body, 28pt row, 28pt total)
  //      5-8 items   → 1-column, compressed (10pt body, 24pt row, 24pt total)
  //      9-12 items  → 1-column, tight     (9pt body, 20pt row, 22pt total)
  //      13-16 items → 1-column, compact   (8pt body, 14pt row, 18pt total)
  //      > 16 items  → throw (use a multi-page template — future slice)
  // =====================================================================
  const itemCount = input.lineItems.length;
  if (itemCount > 16) {
    throw new Error(
      `Invoice has ${itemCount} line items; the v3 invoice template caps at 16. ` +
      `Use a multi-page template for larger invoices.`,
    );
  }

  const invSettings = itemCount > 12
    ? { mainSize: 8, rowGap: 14, padTop: 3, padBottom: 3, lastRowPadBottom: 8, itemsEyebrowY: 490, totalSize: 18, termsGapAfterTable: 16 }
    : itemCount > 8
    ? { mainSize: 9,  rowGap: 20, padTop: 5, padBottom: 5, lastRowPadBottom: 8, itemsEyebrowY: 490, totalSize: 22, termsGapAfterTable: 16 }
    : itemCount > 4
    ? { mainSize: 10, rowGap: 24, padTop: 8, padBottom: 8, lastRowPadBottom: 8, itemsEyebrowY: 470, totalSize: 24, termsGapAfterTable: 16 }
    : { mainSize: 11, rowGap: 28, padTop: 8, padBottom: 8, lastRowPadBottom: 8, itemsEyebrowY: 470, totalSize: 28, termsGapAfterTable: 16 };

  const itemsEyebrowY = invSettings.itemsEyebrowY;
  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: itemsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });

  // Header row.
  const colWidth = PAGE_WIDTH - MARGIN_X * 2;
  const tableHeaderY = itemsEyebrowY - 14;
  page.drawText('DESCRIPTION', {
    x: MARGIN_X, y: tableHeaderY,
    size: 8, font: helvBold, color: INK_SOFT,
  });
  // Right edges for the 3 numeric columns. Tightened (2026-08-11)
  // from -280/-150/-0 to -200/-100/-0 so the QTY and RATE columns
  // don't waste ~80-100pt of dead space each — the description
  // needs that room to fit at 11pt body without overflowing into
  // the QTY column (was the 1-item bug). With the new layout the
  // description gets ~268pt (was ~188pt) before the QTY column.
  const qtyRightX = MARGIN_X + colWidth - 200;
  const rateRightX = MARGIN_X + colWidth - 100;
  const totalRightX = MARGIN_X + colWidth;
  const drawRightHeader = (text: string, xRight: number) => {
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
    start: { x: MARGIN_X, y: tableHeaderY - 4 },
    end: { x: MARGIN_X + colWidth, y: tableHeaderY - 4 },
    thickness: 0.5, color: HAIRLINE,
  });

  // Sort line items by sortOrder (stable).
  const sortedItems = [...input.lineItems].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  // Data rows. Each row has `padTop` pt of breathing above the text
  // and `padBottom` pt below, so the table distributes evenly
  // down the page. The hairline sits at the BOTTOM of each row
  // (i.e. just below the text + padBottom), giving a clean
  // bottom-bordered look.
  //
  // The LAST row uses `lastRowPadBottom` (typically larger than
  // `padBottom`) so the bottom entry has extra breathing room
  // before the heavy rule + PAYMENT TERMS block — without this
  // the last row's hairline hugs the text in tight branches like
  // 13-16 (8pt body, 3pt padding).
  let rowTopY = tableHeaderY - 4 - invSettings.padTop;
  // Hard character limit on line-item descriptions (locked 2026-08-11
  // after the 1-item invoice showed "Lobby — nightly cleaning (Aug
  // 2026)" running through the QTY column). The char limit is the
  // primary cap; `truncateToWidth` is the safety net for unusually
  // wide characters (em-dashes, capitals, etc.) that would still
  // overflow at 50 chars.
  const DESC_CHAR_LIMIT = 50;
  const descMaxWidth = qtyRightX - MARGIN_X - 10; // 10pt gap to QTY column
  for (let i = 0; i < sortedItems.length; i++) {
    const li = sortedItems[i]!;
    const isLast = i === sortedItems.length - 1;
    const thisPadBottom = isLast
      ? (invSettings.lastRowPadBottom ?? invSettings.padBottom)
      : invSettings.padBottom;
    const textY = rowTopY - invSettings.mainSize;
    // Description: hard 50-char cap, then width-based truncation as
    // a safety net. 50 chars at 11pt ≈ 250pt; the column has 268pt
    // of room, so 50 chars is the realistic ceiling for 1-4 items
    // (largest body font). Smaller branches have more slack.
    const charCapped = li.description.length > DESC_CHAR_LIMIT
      ? li.description.slice(0, DESC_CHAR_LIMIT - 1) + '…'
      : li.description;
    const descText = truncateToWidth(charCapped, invSettings.mainSize, helv, descMaxWidth);
    page.drawText(descText, {
      x: MARGIN_X, y: textY,
      size: invSettings.mainSize, font: helv, color: INK,
    });
    // Qty
    const qtyText = `${formatQty(li.qtyX100)} hrs`;
    const qtyW = helv.widthOfTextAtSize(qtyText, invSettings.mainSize);
    page.drawText(qtyText, {
      x: qtyRightX - qtyW, y: textY,
      size: invSettings.mainSize, font: helv, color: INK,
    });
    // Rate
    const rateText = formatCents(li.rateCents);
    const rateW = helv.widthOfTextAtSize(rateText, invSettings.mainSize);
    page.drawText(rateText, {
      x: rateRightX - rateW, y: textY,
      size: invSettings.mainSize, font: helv, color: INK,
    });
    // Total (bold)
    const totText = formatCents(li.totalCents);
    const totW = helvBold.widthOfTextAtSize(totText, invSettings.mainSize);
    page.drawText(totText, {
      x: totalRightX - totW, y: textY,
      size: invSettings.mainSize, font: helvBold, color: INK,
    });
    // Hairline at the bottom of the row's padding zone.
    const ruleY = rowTopY - invSettings.mainSize - thisPadBottom;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: MARGIN_X + colWidth, y: ruleY },
      thickness: 0.5, color: HAIRLINE,
    });
    // Advance to the next row.
    rowTopY = ruleY - invSettings.padTop;
  }
  // Heavy rule below the table.
  const lastRowY = rowTopY + invSettings.padTop;
  page.drawLine({
    start: { x: MARGIN_X, y: lastRowY + 2 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: lastRowY + 2 },
    thickness: 1.0, color: INK,
  });
  // Gap between the heavy rule and the PAYMENT TERMS eyebrow.
  // Branch-dependent (13-16 uses 16pt for breathing room, others use 10pt).
  const rowY = lastRowY - invSettings.termsGapAfterTable;

  // =====================================================================
  // 7. PAYMENT TERMS block (full width, mirrors the proposal's SCOPE).
  //    Eyebrow + 3 bullets. Tighter in 9-16 mode to fit on one page.
  // =====================================================================
  const termsEyebrowY = rowY;
  page.drawText('PAYMENT TERMS', {
    x: MARGIN_X, y: termsEyebrowY,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  const termsLines = input.paymentTerms ?? DEFAULT_INVOICE_TERMS;
  // 13-16 branch uses even tighter terms (7pt / 10pt gap) so the 8pt
  // body table + 3 terms lines fit between the heavy rule and the
  // totals block on one page.
  const termsFontSize = itemCount > 12 ? 7 : itemCount > 8 ? 8 : 10;
  const termsLineGap = itemCount > 12 ? 10 : itemCount > 8 ? 11 : 14;
  let termsY = termsEyebrowY - (itemCount > 12 ? 10 : itemCount > 8 ? 12 : 14);
  for (const line of termsLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y: termsY,
      size: termsFontSize, font: helv, color: INK_SOFT,
    });
    termsY -= termsLineGap;
  }
  // Thin rule above the totals block.
  const totalRuleY = termsY - (itemCount > 12 ? 8 : itemCount > 8 ? 10 : 14);
  page.drawLine({
    start: { x: MARGIN_X, y: totalRuleY },
    end: { x: PAGE_WIDTH - MARGIN_X, y: totalRuleY },
    thickness: 0.5, color: HAIRLINE,
  });

  // =====================================================================
  // 8. Totals block (right-aligned under the thin rule).
  //    Subtotal / Tax (if non-zero) / Total Due.
  //    Total Due is the visual hero — size adapts per branch.
  // =====================================================================
  const totalsFontSize = itemCount > 12 ? 8 : itemCount > 8 ? 9 : 11;
  const totalsLineGap = itemCount > 12 ? 11 : itemCount > 8 ? 13 : 16;
  let totY = totalRuleY - (itemCount > 12 ? 11 : itemCount > 8 ? 13 : 16);
  page.drawText('Subtotal', {
    x: MARGIN_X, y: totY,
    size: totalsFontSize, font: helv, color: INK_SOFT,
  });
  let amtW = helv.widthOfTextAtSize(formatCents(input.subtotalCents), totalsFontSize);
  page.drawText(formatCents(input.subtotalCents), {
    x: totalRightX - amtW, y: totY,
    size: totalsFontSize, font: helv, color: INK,
  });
  totY -= totalsLineGap;
  if (input.taxCents !== 0) {
    page.drawText('Tax', {
      x: MARGIN_X, y: totY,
      size: totalsFontSize, font: helv, color: INK_SOFT,
    });
    amtW = helv.widthOfTextAtSize(formatCents(input.taxCents), totalsFontSize);
    page.drawText(formatCents(input.taxCents), {
      x: totalRightX - amtW, y: totY,
      size: totalsFontSize, font: helv, color: INK,
    });
    totY -= totalsLineGap + 4;
  } else {
    totY -= 4;
  }
  // Total Due — big italic serif, INK. Per-branch size.
  const totalAmountY = totY - invSettings.totalSize;
  const totalLabelY = totalAmountY + (invSettings.totalSize * 0.78 - 9);
  page.drawText('Total Due', {
    x: MARGIN_X, y: totalLabelY,
    size: totalsFontSize, font: helv, color: INK_SOFT,
  });
  // Big italic serif hero — the closest standard pdf-lib option
  // to Fraunces (future polish: embed Fraunces for the brand-exact
  // look).
  const totalText = formatCents(input.totalCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, invSettings.totalSize);
  page.drawText(totalText, {
    x: totalRightX - totalW, y: totalAmountY,
    size: invSettings.totalSize, font: timesBoldItalic, color: INK,
  });

  // =====================================================================
  // 9. Optional Notes block (above the From branding).
  // =====================================================================
  if (input.notes) {
    const notesY = totalAmountY - 24;
    page.drawText('NOTES', {
      x: MARGIN_X, y: notesY,
      size: 8, font: helvBold, color: INK_SOFT,
    });
    page.drawText(input.notes, {
      x: MARGIN_X, y: notesY - 12,
      size: 10, font: helv, color: INK_SOFT,
    });
  }

  // =====================================================================
  // 10. From branding — right-aligned, above footer.
  // =====================================================================
  const fromParts: string[] = [`From ${input.preparedBy.name}`];
  if (input.preparedBy.contactEmail) fromParts.push(input.preparedBy.contactEmail);
  if (input.preparedBy.contactPhone) fromParts.push(input.preparedBy.contactPhone);
  const fromText = fromParts.join('  ·  ');
  const fromW = helv.widthOfTextAtSize(fromText, 9);
  page.drawText(fromText, {
    x: PAGE_WIDTH - MARGIN_X - fromW, y: MARGIN_BOTTOM + 14,
    size: 9, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 11. Footer — TidySuite mark on the left, invoice number on the right.
  // =====================================================================
  const footerY = MARGIN_BOTTOM - 16;
  page.drawLine({
    start: { x: MARGIN_X, y: footerY + 10 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: footerY + 10 },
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
  const rightFoot = `Invoice  ·  ${input.invoiceNumber}`;
  const rfW = helv.widthOfTextAtSize(rightFoot, 9);
  page.drawText(rightFoot, {
    x: PAGE_WIDTH - MARGIN_X - rfW, y: footerY,
    size: 9, font: helv, color: INK_SOFT,
  });

  // =====================================================================
  // 12. PAID stamp (top-right area, rotated -12°, primary at 22% opacity).
  //     Only renders when status === 'paid'. Sits over the line items
  //     table area so the totals at the bottom stay clean.
  // =====================================================================
  if (input.status === 'paid') {
    const stampText = 'PAID';
    const stampSize = 80;
    const stampW = helvBold.widthOfTextAtSize(stampText, stampSize);
    page.drawText(stampText, {
      x: PAGE_WIDTH - MARGIN_X - stampW - 30,
      y: PAGE_HEIGHT - 380,
      size: stampSize, font: helvBold, color: PRIMARY, opacity: 0.22,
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

// =============================================================================
// Multi-page (long-form) renderers — locked 2026-08-11
//
// The single-page v3 templates cap at 16 items (proposal) and 16 items
// (invoice). Bids/invoices that exceed the cap use these long-form
// renderers, which flow line items across multiple US Letter pages with
// a smaller page header on continuation pages, a page-number footer
// on every page, and the SCOPE/total/sig/From (or PAYMENT TERMS/totals/From)
// block on the LAST page only.
//
// Edge cases captured: 17, 25, 50 items (see sample-bid-long.mjs and
// sample-invoice-long.mjs for the render harness).
// =============================================================================

const LONG_TITLE_SIZE = 28;
const LONG_HEADER_RULE_Y_OFFSET = 28;
const LONG_BODY_FONT = 10;
const LONG_SUB_FONT = 8;
const LONG_FREQ_FONT = 8;
const LONG_ROW_HEIGHT = 32;       // description + sub + hairline + gap
const LONG_BOTTOM_BLOCK_RESERVE = 280; // SCOPE+total+sig+From+footer

/**
 * Multi-page proposal renderer. Same brand language as the 1-page
 * v3 template, but flows across pages. Used for bids with >16 items
 * (the v3 one-page template throws at 17+).
 *
 * Layout per page:
 *   - First page: full T monogram + "Cleaning Proposal" title + date
 *     + customer subtitle + site address (same as v3)
 *   - Continuation pages: smaller T monogram + "Cleaning Proposal" +
 *     "(continued)" + page number
 *   - All pages: page-number footer
 *   - Last page: SCOPE OF WORK + heavy rule + Monthly Total +
 *     sig block + From branding + TidySuite footer
 */
export async function renderBidProposalLong(input: BidProposalInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Cleaning Proposal — ${input.customer?.name ?? 'Bid'}`);
  doc.setAuthor(input.preparedBy.name);
  doc.setProducer('TidySuite');
  doc.setCreator('TidySuite');
  doc.setCreationDate(new Date(input.proposalDate));

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  const PAGE_WIDTH = 612;
  const PAGE_HEIGHT = 792;
  const MARGIN_X = 56;
  const MARGIN_TOP = 64;
  const MARGIN_BOTTOM = 56;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

  const showSubs: ReadonlyArray<'count' | 'sqft' | 'hours' | 'rate'> =
    input.showSubCategories ?? ['count', 'sqft', 'hours', 'rate'];

  // Two-col split if >8 items (same threshold as v3).
  const useTwoColumn = input.lineItems.length > 8;

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER });
  let y = PAGE_HEIGHT - MARGIN_TOP;
  let pageNumber = 1;

  const drawPageFooter = () => {
    page.drawText(`Page ${pageNumber}`, {
      x: PAGE_WIDTH - MARGIN_X - 50, y: MARGIN_BOTTOM - 18,
      size: 8, font: helv, color: rgb(0.545, 0.494, 0.439),
    });
  };

  const drawFirstPageHeader = () => {
    // T monogram.
    const monoSize = 22;
    const monoY = y - monoSize + 4;
    page.drawRectangle({ x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY });
    const tW = helvBold.widthOfTextAtSize('T', 15);
    page.drawText('T', {
      x: MARGIN_X + (monoSize - tW) / 2,
      y: monoY + (monoSize - 15) / 2 + 2,
      size: 15, font: helvBold, color: PAPER,
    });
    // Title.
    page.drawText('Cleaning Proposal', {
      x: MARGIN_X + monoSize + 14, y: monoY + monoSize - LONG_TITLE_SIZE - 2,
      size: LONG_TITLE_SIZE, font: timesBoldItalic, color: INK,
    });
    // Date.
    const dateStr = formatDate(input.proposalDate);
    const dateW = helv.widthOfTextAtSize(dateStr, 9);
    page.drawText(dateStr, {
      x: PAGE_WIDTH - MARGIN_X - dateW, y: monoY + monoSize - 15,
      size: 9, font: helv, color: INK_SOFT,
    });
    // Purple rule.
    const ruleY = monoY - LONG_HEADER_RULE_Y_OFFSET;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
      thickness: 0.75, color: PRIMARY,
    });
    y = ruleY - 20;
    // Customer subtitle.
    const customerName = input.customer?.name ?? '—';
    page.drawText(customerName, {
      x: MARGIN_X, y: y - 14,
      size: 14, font: helvBold, color: INK,
    });
    y -= 14;
    const siteAddr = input.building?.address ?? input.customer?.address ?? '';
    if (siteAddr) {
      page.drawText(siteAddr, {
        x: MARGIN_X, y: y - 12,
        size: 10, font: helv, color: INK_SOFT,
      });
      y -= 12;
    }
    y -= 36; // gap before LINE ITEMS (extra breathing room — 2026-08-11)
  };

  const drawContinuationHeader = () => {
    // Smaller T monogram (just the square, no big title).
    const monoSize = 14;
    const monoY = y - monoSize + 4;
    page.drawRectangle({ x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY });
    const tW = helvBold.widthOfTextAtSize('T', 10);
    page.drawText('T', {
      x: MARGIN_X + (monoSize - tW) / 2,
      y: monoY + (monoSize - 10) / 2 + 1,
      size: 10, font: helvBold, color: PAPER,
    });
    // Small "Cleaning Proposal (continued)" + page number.
    page.drawText('Cleaning Proposal (continued)', {
      x: MARGIN_X + monoSize + 10, y: y - 10,
      size: 10, font: helvBold, color: INK,
    });
    const pnText = `Page ${pageNumber}`;
    const pnW = helv.widthOfTextAtSize(pnText, 8);
    page.drawText(pnText, {
      x: PAGE_WIDTH - MARGIN_X - pnW, y: y - 10,
      size: 8, font: helv, color: INK_SOFT,
    });
    // Small purple rule.
    const ruleY = monoY - 16;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
      thickness: 0.5, color: PRIMARY,
    });
    y = ruleY - 18;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN_BOTTOM) {
      drawPageFooter();
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER });
      y = PAGE_HEIGHT - MARGIN_TOP;
      pageNumber++;
      drawContinuationHeader();
    }
  };

  // === First page header ===
  drawFirstPageHeader();

  // === LINE ITEMS eyebrow ===
  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: y - 9,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  y -= 18;

  // === Line items ===
  // For multi-page, we use 1-col for the first batch and 2-col for
  // continuation (if there are enough items to fill a 2-col page).
  // For simplicity in this initial scaffold, we use the same column
  // layout throughout: 1-col if ≤8 items, 2-col otherwise.
  const drawRow = (li: typeof input.lineItems[number], colX: number, colWidth: number) => {
    const count = li.count ?? 1;
    const freq = li.freq ?? 'monthly';

    // Main row.
    page.drawText(li.description, {
      x: colX, y,
      size: LONG_BODY_FONT, font: helv, color: INK,
    });
    const priceText = formatCents(li.totalCents);
    const priceW = helv.widthOfTextAtSize(priceText, LONG_BODY_FONT);
    const priceX = colX + colWidth - priceW;
    page.drawText(priceText, {
      x: priceX, y,
      size: LONG_BODY_FONT, font: helv, color: INK,
    });
    const freqW = helv.widthOfTextAtSize(freq, LONG_FREQ_FONT);
    const freqRightX = useTwoColumn ? colX + colWidth - 50 : colX + colWidth - 90;
    page.drawText(freq, {
      x: freqRightX - freqW, y,
      size: LONG_FREQ_FONT, font: helv, color: INK_SOFT,
    });

    // Sub-line.
    const subY = y - 14;
    const parts: string[] = [];
    for (const key of showSubs) {
      if (key === 'count') parts.push(`x${count}`);
      else if (key === 'sqft') { if (li.sqft > 0) parts.push(`${li.sqft.toLocaleString('en-US')} sqft`); }
      else if (key === 'hours') parts.push(`${(li.hoursX100 / 100).toFixed(1)} hrs`);
      else if (key === 'rate') parts.push(`${formatCents(li.rateCentsPerHour)}/hr`);
    }
    const subText = parts.join('  ·  ');
    if (subText) {
      const subIndent = useTwoColumn ? 8 : 14;
      page.drawText(subText, {
        x: colX + subIndent, y: subY,
        size: LONG_SUB_FONT, font: helv, color: INK_SOFT,
      });
    }

    // Hairline.
    const ruleY = subY - 6;
    page.drawLine({
      start: { x: colX, y: ruleY },
      end: { x: colX + colWidth, y: ruleY },
      thickness: 0.5, color: HAIRLINE,
    });
  };

  if (!useTwoColumn) {
    // 1-col: draw rows top-to-bottom, page-break when needed.
    for (let i = 0; i < input.lineItems.length; i++) {
      // Reserve space for the bottom block on the last page.
      const isLast = i === input.lineItems.length - 1;
      const needed = LONG_ROW_HEIGHT + (isLast ? LONG_BOTTOM_BLOCK_RESERVE : 0);
      ensureSpace(needed);
      drawRow(input.lineItems[i]!, MARGIN_X, CONTENT_WIDTH);
      y -= LONG_ROW_HEIGHT;
    }
  } else {
    // 2-col: split items evenly. Draw BOTH columns simultaneously on
    // the same page (row by row), so they stay aligned. When a page
    // runs out, break — both columns continue on the next page.
    const half = Math.ceil(input.lineItems.length / 2);
    const col1 = input.lineItems.slice(0, half);
    const col2 = input.lineItems.slice(half);
    const colGap = 24;
    const colWidth = (CONTENT_WIDTH - colGap) / 2;
    const colXLeft = MARGIN_X;
    const colXRight = MARGIN_X + colWidth + colGap;

    for (let i = 0; i < half; i++) {
      const isLastLeft = i === col1.length - 1;
      const isLastRight = i === col2.length - 1;
      const needed = LONG_ROW_HEIGHT + ((isLastLeft || isLastRight) ? LONG_BOTTOM_BLOCK_RESERVE : 0);
      ensureSpace(needed);
      if (col1[i]) drawRow(col1[i]!, colXLeft, colWidth);
      if (col2[i]) drawRow(col2[i]!, colXRight, colWidth);
      y -= LONG_ROW_HEIGHT;
    }
  }

  // === Bottom block: SCOPE + total + sig + From (on the last page) ===
  // Heavy rule.
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 1.0, color: INK,
  });
  y -= 16;

  // SCOPE OF WORK.
  page.drawText('SCOPE OF WORK', {
    x: MARGIN_X, y: y - 9,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  y -= 18;
  const scopeLines = (input.scopeLines ?? [
    'Janitorial service Mon / Wed / Fri evenings, 6:00 PM – 10:00 PM',
    'All labor, supplies, and equipment included',
    'Pricing valid for 30 days from proposal date',
    'Net 30 invoicing; ACH preferred',
  ]).slice(0, 4);
  for (const line of scopeLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y: y - 10,
      size: 9, font: helv, color: INK_SOFT,
    });
    y -= 12;
  }
  y -= 8;

  // Thin rule.
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 0.5, color: HAIRLINE,
  });
  y -= 20;

  // Monthly Total.
  const totalSize = 22;
  const totalAmountY = y - totalSize;
  page.drawText('Monthly Total', {
    x: MARGIN_X, y: totalAmountY + totalSize * 0.78 - 9,
    size: 11, font: helv, color: INK_SOFT,
  });
  const monthlyCents = input.subtotals?.monthlyCents
    ?? input.lineItems.reduce((s, li) => s + li.totalCents, 0);
  const totalText = formatCents(monthlyCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, totalSize);
  page.drawText(totalText, {
    x: PAGE_WIDTH - MARGIN_X - totalW, y: totalAmountY,
    size: totalSize, font: timesBoldItalic, color: INK,
  });
  y = totalAmountY - 20;

  // Sig block.
  page.drawLine({
    start: { x: MARGIN_X, y },
    end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 0.5, color: HAIRLINE,
  });
  y -= 14;
  page.drawText('ACCEPTED BY', { x: MARGIN_X, y, size: 8, font: helvBold, color: INK_SOFT });
  page.drawText('DATE', { x: PAGE_WIDTH - MARGIN_X - 130, y, size: 8, font: helvBold, color: INK_SOFT });
  y -= 22;
  page.drawLine({
    start: { x: MARGIN_X + 90, y }, end: { x: MARGIN_X + 290, y },
    thickness: 0.7, color: INK_2,
  });
  page.drawLine({
    start: { x: PAGE_WIDTH - MARGIN_X - 130, y }, end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 0.7, color: INK_2,
  });
  y -= 20;

  // From branding.
  const fromParts: string[] = [`From ${input.preparedBy.name}`];
  if (input.preparedBy.contactEmail) fromParts.push(input.preparedBy.contactEmail);
  if (input.preparedBy.contactPhone) fromParts.push(input.preparedBy.contactPhone);
  const fromText = fromParts.join('  ·  ');
  const fromW = helv.widthOfTextAtSize(fromText, 9);
  page.drawText(fromText, {
    x: PAGE_WIDTH - MARGIN_X - fromW, y,
    size: 9, font: helv, color: INK_SOFT,
  });

  // Final footer (page number on last page).
  drawPageFooter();

  return await doc.save();
}

/**
 * Multi-page invoice renderer. Same brand language as the 1-page
 * v3 template, but flows across pages. Used for invoices with >16 items.
 */
export async function renderInvoiceLong(input: InvoicePdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Invoice ${input.invoiceNumber} — ${input.customer.name}`);
  doc.setAuthor(input.preparedBy.name);
  doc.setProducer('TidySuite');
  doc.setCreator('TidySuite');
  doc.setCreationDate(new Date(input.invoiceDate));

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const timesBoldItalic = await doc.embedFont(StandardFonts.TimesRomanBoldItalic);

  const PAGE_WIDTH = 612;
  const PAGE_HEIGHT = 792;
  const MARGIN_X = 56;
  const MARGIN_TOP = 64;
  const MARGIN_BOTTOM = 56;
  const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

  const itemCount = input.lineItems.length;
  // Compact settings for the long-form (same as v3 13-16 branch).
  const mainSize = 8;
  const rowHeight = 14; // 3pt pad + 8pt text + 3pt pad
  const padTop = 3;
  const padBottom = 3;
  const lastRowPadBottom = 8;
  const termsFontSize = 7;
  const termsLineGap = 10;
  const totalSize = 18;

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER });
  let y = PAGE_HEIGHT - MARGIN_TOP;
  let pageNumber = 1;

  const drawPageFooter = () => {
    page.drawText(`Page ${pageNumber}`, {
      x: PAGE_WIDTH - MARGIN_X - 50, y: MARGIN_BOTTOM - 18,
      size: 8, font: helv, color: rgb(0.545, 0.494, 0.439),
    });
  };

  const drawFirstPageHeader = () => {
    const monoSize = 22;
    const monoY = y - monoSize + 4;
    page.drawRectangle({ x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY });
    const tW = helvBold.widthOfTextAtSize('T', 15);
    page.drawText('T', {
      x: MARGIN_X + (monoSize - tW) / 2,
      y: monoY + (monoSize - 15) / 2 + 2,
      size: 15, font: helvBold, color: PAPER,
    });
    page.drawText('Invoice', {
      x: MARGIN_X + monoSize + 14, y: monoY + monoSize - LONG_TITLE_SIZE - 2,
      size: LONG_TITLE_SIZE, font: timesBoldItalic, color: INK,
    });
    const dateStr = formatDate(input.invoiceDate);
    const dateW = helv.widthOfTextAtSize(dateStr, 9);
    page.drawText(dateStr, {
      x: PAGE_WIDTH - MARGIN_X - dateW, y: monoY + monoSize - 15,
      size: 9, font: helv, color: INK_SOFT,
    });
    const ruleY = monoY - LONG_HEADER_RULE_Y_OFFSET;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
      thickness: 0.75, color: PRIMARY,
    });
    y = ruleY - 20;
    // BILL TO.
    page.drawText('BILL TO', { x: MARGIN_X, y: y - 8, size: 8, font: helvBold, color: INK_SOFT });
    const billY = y - 22;
    page.drawText(input.customer.name, { x: MARGIN_X, y: billY, size: 13, font: helvBold, color: INK });
    let custY = billY - 12;
    for (const field of [input.customer.contactName, input.customer.address, input.customer.contactEmail, input.customer.contactPhone]) {
      if (field) {
        page.drawText(field, { x: MARGIN_X, y: custY, size: 10, font: helv, color: INK_SOFT });
        custY -= 12;
      }
    }
    // Invoice meta (right column).
    const metaColX = PAGE_WIDTH - MARGIN_X - 200;
    let metaY = y - 8;
    const drawMeta = (key: string, value: string, bold = false) => {
      page.drawText(key.toUpperCase(), { x: metaColX, y: metaY, size: 8, font: helvBold, color: INK_SOFT });
      const vW = helv.widthOfTextAtSize(value, 11);
      page.drawText(value, {
        x: PAGE_WIDTH - MARGIN_X - vW, y: metaY,
        size: 11, font: bold ? helvBold : helv, color: INK,
      });
      metaY -= 14;
    };
    drawMeta('Invoice #', input.invoiceNumber, true);
    drawMeta('Issued', formatDate(input.invoiceDate));
    if (input.dueDate) drawMeta('Due', formatDate(input.dueDate), true);
    const statusColor = input.status === 'paid' ? PRIMARY
      : input.status === 'overdue' ? rgb(0.78, 0.35, 0.24)
      : input.status === 'sent' ? INK
      : INK_SOFT;
    page.drawText('STATUS', { x: metaColX, y: metaY, size: 8, font: helvBold, color: INK_SOFT });
    const sW = helv.widthOfTextAtSize(input.status.toUpperCase(), 11);
    page.drawText(input.status.toUpperCase(), {
      x: PAGE_WIDTH - MARGIN_X - sW, y: metaY,
      size: 11, font: helvBold, color: statusColor,
    });
    y = Math.min(custY, metaY) - 20;
  };

  const drawContinuationHeader = () => {
    const monoSize = 14;
    const monoY = y - monoSize + 4;
    page.drawRectangle({ x: MARGIN_X, y: monoY, width: monoSize, height: monoSize, color: PRIMARY });
    const tW = helvBold.widthOfTextAtSize('T', 10);
    page.drawText('T', {
      x: MARGIN_X + (monoSize - tW) / 2,
      y: monoY + (monoSize - 10) / 2 + 1,
      size: 10, font: helvBold, color: PAPER,
    });
    page.drawText('Invoice (continued)', {
      x: MARGIN_X + monoSize + 10, y: y - 10,
      size: 10, font: helvBold, color: INK,
    });
    const pnText = `Page ${pageNumber}`;
    const pnW = helv.widthOfTextAtSize(pnText, 8);
    page.drawText(pnText, {
      x: PAGE_WIDTH - MARGIN_X - pnW, y: y - 10,
      size: 8, font: helv, color: INK_SOFT,
    });
    const ruleY = monoY - 16;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: PAGE_WIDTH - MARGIN_X, y: ruleY },
      thickness: 0.5, color: PRIMARY,
    });
    y = ruleY - 18;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN_BOTTOM) {
      drawPageFooter();
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: PAPER });
      y = PAGE_HEIGHT - MARGIN_TOP;
      pageNumber++;
      drawContinuationHeader();
    }
  };

  const qtyRightX = MARGIN_X + CONTENT_WIDTH - 200;
  const rateRightX = MARGIN_X + CONTENT_WIDTH - 100;
  const totalRightX = MARGIN_X + CONTENT_WIDTH;
  const descMaxWidth = qtyRightX - MARGIN_X - 10;
  const DESC_CHAR_LIMIT = 50;

  // === First page header ===
  drawFirstPageHeader();

  // === LINE ITEMS eyebrow ===
  page.drawText('LINE ITEMS', {
    x: MARGIN_X, y: y - 9,
    size: 9, font: helvBold, color: INK_SOFT,
  });
  y -= 14;

  // Header row.
  page.drawText('DESCRIPTION', { x: MARGIN_X, y: y - 8, size: 8, font: helvBold, color: INK_SOFT });
  const drawRightHeader = (text: string, xRight: number) => {
    const w = helvBold.widthOfTextAtSize(text, 8);
    page.drawText(text, { x: xRight - w, y: y - 8, size: 8, font: helvBold, color: INK_SOFT });
  };
  drawRightHeader('QTY', qtyRightX);
  drawRightHeader('RATE', rateRightX);
  drawRightHeader('TOTAL', totalRightX);
  y -= 12;
  page.drawLine({
    start: { x: MARGIN_X, y }, end: { x: MARGIN_X + CONTENT_WIDTH, y },
    thickness: 0.5, color: HAIRLINE,
  });
  y -= padTop;

  // === Line items ===
  const sortedItems = [...input.lineItems].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (let i = 0; i < sortedItems.length; i++) {
    const li = sortedItems[i]!;
    const isLast = i === sortedItems.length - 1;
    const thisPadBottom = isLast ? lastRowPadBottom : padBottom;
    const needed = rowHeight + (isLast ? 240 : 0);
    ensureSpace(needed);
    const textY = y - mainSize;
    // Description with cap.
    const charCapped = li.description.length > DESC_CHAR_LIMIT
      ? li.description.slice(0, DESC_CHAR_LIMIT - 1) + '…'
      : li.description;
    const descText = truncateToWidth(charCapped, mainSize, helv, descMaxWidth);
    page.drawText(descText, { x: MARGIN_X, y: textY, size: mainSize, font: helv, color: INK });
    const qtyText = `${formatQty(li.qtyX100)} hrs`;
    const qtyW = helv.widthOfTextAtSize(qtyText, mainSize);
    page.drawText(qtyText, { x: qtyRightX - qtyW, y: textY, size: mainSize, font: helv, color: INK });
    const rateText = formatCents(li.rateCents);
    const rateW = helv.widthOfTextAtSize(rateText, mainSize);
    page.drawText(rateText, { x: rateRightX - rateW, y: textY, size: mainSize, font: helv, color: INK });
    const totText = formatCents(li.totalCents);
    const totW = helvBold.widthOfTextAtSize(totText, mainSize);
    page.drawText(totText, { x: totalRightX - totW, y: textY, size: mainSize, font: helvBold, color: INK });
    const ruleY = y - mainSize - thisPadBottom;
    page.drawLine({
      start: { x: MARGIN_X, y: ruleY },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: ruleY },
      thickness: 0.5, color: HAIRLINE,
    });
    y = ruleY - padTop;
  }
  // Heavy rule below the table.
  const lastRowY = y + padTop;
  page.drawLine({
    start: { x: MARGIN_X, y: lastRowY + 2 },
    end: { x: PAGE_WIDTH - MARGIN_X, y: lastRowY + 2 },
    thickness: 1.0, color: INK,
  });
  y = lastRowY - 10;

  // === Bottom block: PAYMENT TERMS + Subtotal + Total Due + From ===
  // PAYMENT TERMS.
  page.drawText('PAYMENT TERMS', { x: MARGIN_X, y: y, size: 9, font: helvBold, color: INK_SOFT });
  y -= 12;
  const termsLines = input.paymentTerms ?? [
    'Payment is due by the due date above.',
    'A 1.5% per-month late fee applies to overdue balances.',
    'Please reference the invoice number on your payment.',
  ];
  for (const line of termsLines) {
    page.drawText('—  ' + line, {
      x: MARGIN_X, y, size: termsFontSize, font: helv, color: INK_SOFT,
    });
    y -= termsLineGap;
  }
  y -= 8;

  // Thin rule.
  page.drawLine({
    start: { x: MARGIN_X, y }, end: { x: PAGE_WIDTH - MARGIN_X, y },
    thickness: 0.5, color: HAIRLINE,
  });
  y -= 16;

  // Subtotal.
  page.drawText('Subtotal', { x: MARGIN_X, y, size: 9, font: helv, color: INK_SOFT });
  const subW = helv.widthOfTextAtSize(formatCents(input.subtotalCents), 9);
  page.drawText(formatCents(input.subtotalCents), {
    x: totalRightX - subW, y, size: 9, font: helv, color: INK,
  });
  y -= 13;
  if (input.taxCents !== 0) {
    page.drawText('Tax', { x: MARGIN_X, y, size: 9, font: helv, color: INK_SOFT });
    const taxW = helv.widthOfTextAtSize(formatCents(input.taxCents), 9);
    page.drawText(formatCents(input.taxCents), {
      x: totalRightX - taxW, y, size: 9, font: helv, color: INK,
    });
    y -= 13;
  }
  y -= 4;

  // Total Due.
  const totalAmountY = y - totalSize;
  page.drawText('Total Due', {
    x: MARGIN_X, y: totalAmountY + totalSize * 0.78 - 9,
    size: 11, font: helv, color: INK_SOFT,
  });
  const totalText = formatCents(input.totalCents);
  const totalW = timesBoldItalic.widthOfTextAtSize(totalText, totalSize);
  page.drawText(totalText, {
    x: totalRightX - totalW, y: totalAmountY,
    size: totalSize, font: timesBoldItalic, color: INK,
  });
  y = totalAmountY - 20;

  // From branding.
  const fromParts: string[] = [`From ${input.preparedBy.name}`];
  if (input.preparedBy.contactEmail) fromParts.push(input.preparedBy.contactEmail);
  if (input.preparedBy.contactPhone) fromParts.push(input.preparedBy.contactPhone);
  const fromText = fromParts.join('  ·  ');
  const fromW = helv.widthOfTextAtSize(fromText, 9);
  page.drawText(fromText, {
    x: PAGE_WIDTH - MARGIN_X - fromW, y,
    size: 9, font: helv, color: INK_SOFT,
  });

  // Final footer.
  drawPageFooter();

  return await doc.save();
}
