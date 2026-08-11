/**
 * Edge-case renders for proposal + invoice v3 templates.
 *
 * Renders one PDF per (template, item-count) combo where the item
 * count is the MIN and MAX of each rule-case branch:
 *   proposal + invoice:  1, 4, 5, 8, 9, 16
 *
 * Run: `node scripts/edge-cases.mjs`
 * Writes `tmp/edge-{proposal|inv}-Nitems.pdf` + `-1.png`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderBidProposal, renderInvoice } from '/Users/mo/Documents/tidy-software/tidy/app/src/lib/pdf.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PROPOSAL_BASE = {
  proposalDate: '2026-08-11T00:00:00.000Z',
  preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
  customer: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
  building: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
  subtotals: { laborCents: 0, consumablesCents: 0, overheadCents: 0, profitCents: 0, perVisitCents: 0, monthlyCents: 0 },
};

const INVOICE_BASE = {
  invoiceNumber: 'INV-2026-0001',
  invoiceDate: '2026-08-04T00:00:00.000Z',
  dueDate: '2026-09-04T00:00:00.000Z',
  status: 'sent',
  preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
  customer: {
    name: 'Bayside Tower',
    contactName: 'Sarah Lin',
    address: '500 Bay St, San Francisco, CA',
    contactEmail: '[email protected]',
    contactPhone: '+1 555 0150',
  },
  taxCents: 0,
};

const COUNTS = [1, 4, 5, 8, 9, 12, 13, 16];

function buildProposalLineItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    description: `${['Lobby','Offices','Restrooms','Day porter','Conference A','Conference B','Open offices','Private offices','Break rooms','Hallways','Stairwells','Elevator cabs','Loading dock','Window interior','Storage','Mechanical'][i % 16]}`,
    task: 'general',
    sqft: 1000 + i * 100,
    hoursX100: 100 + i * 25,
    rateCentsPerHour: 5800,
    totalCents: (100 + i * 25) * 58,
    count: i === 2 ? 2 : 1,  // one row uses x2 for variety
    freq: i === n - 1 ? 'per visit' : 'monthly',
  }));
}

function buildInvoiceLineItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    description: `${['Lobby — nightly cleaning','Offices — nightly cleaning','Restrooms — nightly cleaning','Day porter — daytime coverage','Conference A','Conference B','Open offices','Private offices','Break rooms','Hallways','Stairwells','Elevator cabs','Loading dock','Window interior','Storage','Mechanical'][i % 16]} (Aug 2026)`,
    qtyX100: 100 + i * 25,
    rateCents: 5800,
    totalCents: (100 + i * 25) * 58,
    sortOrder: i,
  }));
}

const outDir = join(__dirname, '..', '..', 'tmp', 'edge-cases');
mkdirSync(outDir, { recursive: true });

for (const n of COUNTS) {
  // Proposal.
  {
    const lis = buildProposalLineItems(n);
    const monthlyCents = lis.reduce((s, li) => s + li.totalCents, 0);
    const input = {
      ...PROPOSAL_BASE,
      lineItems: lis,
      subtotals: { ...PROPOSAL_BASE.subtotals, monthlyCents },
    };
    const bytes = await renderBidProposal(input);
    const pdfPath = join(outDir, `proposal-${String(n).padStart(2, '0')}items.pdf`);
    writeFileSync(pdfPath, bytes);
    console.log(`proposal ${n} items: ${bytes.length} bytes → ${pdfPath}`);
  }
  // Invoice.
  {
    const lis = buildInvoiceLineItems(n);
    const sub = lis.reduce((s, li) => s + li.totalCents, 0);
    const input = {
      ...INVOICE_BASE,
      lineItems: lis,
      subtotalCents: sub,
      totalCents: sub,
    };
    const bytes = await renderInvoice(input);
    const pdfPath = join(outDir, `invoice-${String(n).padStart(2, '0')}items.pdf`);
    writeFileSync(pdfPath, bytes);
    console.log(`invoice ${n} items: ${bytes.length} bytes → ${pdfPath}`);
  }
}

console.log(`\nWrote 12 PDFs to ${outDir}`);
console.log(`Convert to PNG with:`);
console.log(`  for f in ${outDir}/*.pdf; do pdftocairo -png -r 144 "$f" "$f"; done`);
