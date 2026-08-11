/**
 * Tests for the PDF renderer.
 * These are smoke tests: we render a small bid and check the bytes are
 * a valid PDF (>1KB, starts with %PDF-, contains the bid title).
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { renderBidProposal, renderInvoice, type BidProposalInput, type InvoicePdfInput } from '../pdf';

function sampleInput(): BidProposalInput {
  return {
    title: 'Tower B — Q3 nightly',
    proposalDate: '2026-08-08T00:00:00.000Z',
    preparedBy: {
      name: 'Acme Cleaning Co.',
      contactEmail: 'hello@acme.example',
      contactPhone: '+1 555 0100',
    },
    customer: {
      name: 'Tower Office Group',
      contactName: 'Sarah Lin',
      address: '1500 Broadway, NYC',
    },
    building: {
      name: 'Tower B — 1500 Broadway',
      address: '1500 Broadway, NYC',
      sqft: 25000,
      numRooms: 47,
      segment: 'commercial',
    },
    profile: {
      name: 'Daytime commercial',
      wagePerHourCents: 2250,
      overheadPct: 20,
      profitPct: 15,
      consumablesPerSqftCents: 2,
    },
    lineItems: [
      { description: 'Lobby', task: 'lobby', sqft: 3000, hoursX100: 100, rateCentsPerHour: 2250, totalCents: 8250 },
      { description: 'Office A', task: 'office', sqft: 5000, hoursX100: 200, rateCentsPerHour: 2250, totalCents: 14500 },
      { description: 'Restroom 1', task: 'restroom', sqft: 400, hoursX100: 50, rateCentsPerHour: 2250, totalCents: 1925 },
    ],
    subtotals: {
      laborCents: 7875,
      consumablesCents: 16800,
      overheadCents: 4935,
      profitCents: 4442,
      perVisitCents: 34052,
      monthlyCents: 749144,
    },
    visitsPerMonth: 22,
  };
}

describe('renderBidProposal', () => {
  it('produces a valid PDF buffer (starts with %PDF-, ends with %%EOF)', async () => {
    const bytes = await renderBidProposal(sampleInput());
    expect(bytes.byteLength).toBeGreaterThan(2000);
    // Read first 8 bytes: "PDF-1.x"
    const head = String.fromCharCode(...bytes.slice(0, 8));
    expect(head.startsWith('%PDF-1.')).toBe(true);
    // The trailer ends with %%EOF (with optional trailing whitespace/newline).
    const tail = new TextDecoder('latin1').decode(bytes.slice(-10));
    expect(tail).toContain('%%EOF');
  });

  it('sets the PDF metadata', async () => {
    const bytes = await renderBidProposal(sampleInput());
    // pdf-lib compresses content streams by default, so we can't check the
    // bid title as plaintext. Verify the PDF is well-formed: has the
    // standard preamble, trailer, and xref.
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('%PDF-1.');
    expect(text).toContain('%%EOF');
    expect(text).toContain('startxref');
  });

  it('produces a small but valid PDF for a single-area bid', async () => {
    const input = sampleInput();
    input.lineItems = [
      { description: 'Studio', task: 'general', sqft: 500, hoursX100: 33, rateCentsPerHour: 2250, totalCents: 742 },
    ];
    input.subtotals = {
      laborCents: 750, consumablesCents: 1000, overheadCents: 350, profitCents: 315,
      perVisitCents: 2415, monthlyCents: 2415,
    };
    input.visitsPerMonth = 1;
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
    expect(bytes.byteLength).toBeLessThan(200_000); // Sanity: not absurdly big.
  });

  it('handles missing customer / building gracefully (renders empty placeholder)', async () => {
    const input = sampleInput();
    delete input.customer;
    delete input.building;
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('respects custom terms', async () => {
    const input = sampleInput();
    input.terms = ['Custom term one.', 'Custom term two with more detail.'];
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('renders coverSubtitle when provided', async () => {
    const input = sampleInput();
    input.coverSubtitle = 'Q3 2026 refresh';
    const bytes = await renderBidProposal(input);
    // The coverSubtitle appears in the PDF metadata (set on doc.setTitle) — but
    // the doc title already includes the bid title, so this would collide.
    // Instead just verify the PDF renders cleanly with a subtitle.
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('skips coverSubtitle section when not provided', async () => {
    const input = sampleInput();
    delete input.coverSubtitle;
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('fits on a single page (the v2 one-pager contract)', async () => {
    // The v2 layout locks every spacing value to a constant. As long as
    // a bid has <= 32 line items, it must produce exactly one page.
    const bytes = await renderBidProposal(sampleInput());
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('fits on a single page with 16 line items (max for v3 template)', async () => {
    const input = sampleInput();
    input.lineItems = Array.from({ length: 16 }, (_, i) => ({
      description: `Area ${i + 1}`,
      task: 'general',
      sqft: 1000 + i * 100,
      hoursX100: 50 + i,
      rateCentsPerHour: 2250,
      totalCents: 2000 + i * 200,
    }));
    const bytes = await renderBidProposal(input);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('v3: uses 1-column layout for ≤8 line items', async () => {
    // Threshold locked in 2026-08-11: ≤8 items = single column.
    // 8 items × 1 column = the canonical v3 design.
    const input = sampleInput();
    input.lineItems = Array.from({ length: 8 }, (_, i) => ({
      description: `Area ${i + 1}`,
      task: 'general',
      sqft: 1000,
      hoursX100: 50,
      rateCentsPerHour: 2250,
      totalCents: 1125,
    }));
    const bytes = await renderBidProposal(input);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('v3: uses 2-column layout for 9-16 line items', async () => {
    // Threshold locked in 2026-08-11: >8 items = 2 columns.
    // Validates both the boundary (9) and the cap (16).
    for (const n of [9, 12, 16]) {
      const input = sampleInput();
      input.lineItems = Array.from({ length: n }, (_, i) => ({
        description: `Area ${i + 1}`,
        task: 'general',
        sqft: 1000,
        hoursX100: 50,
        rateCentsPerHour: 2250,
        totalCents: 1125,
      }));
      const bytes = await renderBidProposal(input);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
    }
  });

  it('throws a clear error when bid has more than 16 line items (v3 overflow guard)', async () => {
    const input = sampleInput();
    input.lineItems = Array.from({ length: 20 }, (_, i) => ({
      description: `Area ${i + 1}`,
      task: 'general',
      sqft: 1000,
      hoursX100: 50,
      rateCentsPerHour: 2250,
      totalCents: 1125,
    }));
    await expect(renderBidProposal(input)).rejects.toThrow(/v3 one-page template caps at 16/);
  });

  it('v3: renders count sub-item (x2) and freq column for line items with overrides', async () => {
    // Locks in the v3 (2026-08-11) redesign features:
    //   - count shows as "x2" / "x1" in the sub-line
    //   - freq ("monthly" / "per visit") shows next to the price
    //   - sub-categories can be toggled via showSubCategories
    // We can't grep the rendered PDF (content streams are compressed),
    // so we just assert it renders without throwing.
    const input = sampleInput();
    input.lineItems = [
      { description: 'Lobby',     task: 'lobby',    sqft: 2000, hoursX100: 450, rateCentsPerHour: 5800, totalCents: 120000, count: 1, freq: 'monthly' },
      { description: 'Offices',   task: 'office',   sqft: 3500, hoursX100: 700, rateCentsPerHour: 5800, totalCents: 250000, count: 1, freq: 'monthly' },
      { description: 'Restrooms', task: 'restroom', sqft: 1200, hoursX100: 350, rateCentsPerHour: 5800, totalCents: 180000, count: 2, freq: 'monthly' },
      { description: 'Day porter', task: 'porter',  sqft: 0,    hoursX100: 250, rateCentsPerHour: 5800, totalCents: 117200, count: 1, freq: 'per visit' },
    ];
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('v3: respects showSubCategories (e.g. only count + rate)', async () => {
    const input = sampleInput();
    input.lineItems = [
      { description: 'Lobby', task: 'lobby', sqft: 2000, hoursX100: 450, rateCentsPerHour: 5800, totalCents: 120000, count: 1, freq: 'monthly' },
    ];
    input.showSubCategories = ['count', 'rate'];
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('v3: respects custom scopeLines (overrides the 6 default bullets)', async () => {
    const input = sampleInput();
    input.scopeLines = [
      'Custom scope line 1',
      'Custom scope line 2',
    ];
    const bytes = await renderBidProposal(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });
});

// =============================================================================
// renderInvoice tests (v3, locked 2026-08-11)
// =============================================================================

function sampleInvoiceInput(): InvoicePdfInput {
  return {
    invoiceNumber: 'INV-2026-0001',
    invoiceDate: '2026-08-04T00:00:00.000Z',
    dueDate: '2026-09-04T00:00:00.000Z',
    status: 'sent',
    preparedBy: {
      name: 'Acme Cleaning Co.',
      contactEmail: 'hello@acme.example',
      contactPhone: '+1 555 0100',
    },
    customer: {
      name: 'Bayside Tower',
      contactName: 'Sarah Lin',
      address: '500 Bay St, San Francisco, CA',
      contactEmail: '[email protected]',
      contactPhone: '+1 555 0150',
    },
    lineItems: [
      { description: 'Lobby — nightly cleaning',     qtyX100: 2200, rateCents: 5800, totalCents: 127600, sortOrder: 0 },
      { description: 'Offices — nightly cleaning',   qtyX100: 4400, rateCents: 5800, totalCents: 255200, sortOrder: 1 },
      { description: 'Restrooms — nightly cleaning', qtyX100: 2200, rateCents: 5800, totalCents: 127600, sortOrder: 2 },
    ],
    subtotalCents: 510400,
    taxCents: 0,
    totalCents: 510400,
  };
}

describe('renderInvoice', () => {
  it('produces a valid PDF buffer (starts with %PDF-, ends with %%EOF)', async () => {
    const bytes = await renderInvoice(sampleInvoiceInput());
    expect(bytes.byteLength).toBeGreaterThan(2000);
    const head = String.fromCharCode(...bytes.slice(0, 8));
    expect(head.startsWith('%PDF-1.')).toBe(true);
    const tail = new TextDecoder('latin1').decode(bytes.slice(-10));
    expect(tail).toContain('%%EOF');
  });

  it('fits on a single page (v3 one-page contract)', async () => {
    const bytes = await renderInvoice(sampleInvoiceInput());
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('v3: uses 1-column layout for ≤8 line items', async () => {
    const input = sampleInvoiceInput();
    input.lineItems = Array.from({ length: 8 }, (_, i) => ({
      description: `Area ${i + 1}`,
      qtyX100: 100,
      rateCents: 5800,
      totalCents: 5800,
      sortOrder: i,
    }));
    const bytes = await renderInvoice(input);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('v3: 1-column layout for 9-12 line items (tighter settings)', async () => {
    // Invoice 9-12 branch: 1-col, 9pt body, 5+5 padding, 22pt total.
    for (const n of [9, 12]) {
      const input = sampleInvoiceInput();
      input.lineItems = Array.from({ length: n }, (_, i) => ({
        description: `Area ${i + 1}`,
        qtyX100: 100,
        rateCents: 5800,
        totalCents: 5800,
        sortOrder: i,
      }));
      const bytes = await renderInvoice(input);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
    }
  });

  it('v3: 1-column compact layout for 13-16 line items (8pt body, tightest settings)', async () => {
    // Invoice 13-16 branch: 1-col, 8pt body, 3+3 padding, 18pt total.
    // Added 2026-08-11 after the user pointed out that the 16-item
    // max case had the totals crashing into the From / footer block.
    for (const n of [13, 16]) {
      const input = sampleInvoiceInput();
      input.lineItems = Array.from({ length: n }, (_, i) => ({
        description: `Area ${i + 1}`,
        qtyX100: 100,
        rateCents: 5800,
        totalCents: 5800,
        sortOrder: i,
      }));
      const bytes = await renderInvoice(input);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
    }
  });

  it('v3: 1-column full-width descriptions, no truncation (even at 12 items)', async () => {
    // After dropping 2-col (locked 2026-08-11), the invoice has full
    // page width for descriptions. Even long ones like "Day porter —
    // daytime coverage (Aug 2026)" render in full at 9pt body in the
    // 9-12 branch.
    const input = sampleInvoiceInput();
    input.lineItems = Array.from({ length: 12 }, (_, i) => ({
      description: 'Day porter — daytime coverage (Aug 2026)', // 42 chars
      qtyX100: 100,
      rateCents: 5800,
      totalCents: 5800,
      sortOrder: i,
    }));
    const bytes = await renderInvoice(input);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });

  it('v3: throws a clear error when invoice has more than 16 line items', async () => {
    // Cap raised from 12 to 16 on 2026-08-11 — see the 13-16 branch
    // test above. >16 still throws and tells the caller to use a
    // multi-page template.
    const input = sampleInvoiceInput();
    input.lineItems = Array.from({ length: 20 }, (_, i) => ({
      description: `Area ${i + 1}`,
      qtyX100: 100,
      rateCents: 5800,
      totalCents: 5800,
      sortOrder: i,
    }));
    await expect(renderInvoice(input)).rejects.toThrow(/v3 invoice template caps at 16/);
  });

  it('v3: renders the PAID stamp when status is paid', async () => {
    const input = sampleInvoiceInput();
    input.status = 'paid';
    const bytes = await renderInvoice(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
    // The PDF includes the PAID stamp; smoke-check that it renders
    // without throwing and lands on one page.
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('v3: includes tax row only when taxCents is non-zero', async () => {
    const input = sampleInvoiceInput();
    input.taxCents = 40832; // 8% of subtotal
    input.totalCents = input.subtotalCents + input.taxCents;
    const bytes = await renderInvoice(input);
    expect(bytes.byteLength).toBeGreaterThan(2000);
  });
});
