/**
 * Edge-case samples for the multi-page (long-form) invoice renderer.
 * Captures what happens at 17, 25, and 50 items — the cases the v3
 * one-page template throws on.
 *
 * Run: `node scripts/sample-invoice-long.mjs`
 * Writes `tmp/long-form/invoice-{17,25,50}items.pdf` + `-1.png`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const pdfPath = '/Users/mo/Documents/tidy-software/tidy/app/src/lib/pdf.ts';
const { renderInvoiceLong } = await import(pdfPath);

const BASE = {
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

const AREA_NAMES = [
  'Lobby — nightly cleaning', 'Offices — nightly cleaning', 'Restrooms — nightly cleaning',
  'Day porter — daytime coverage', 'Conference A', 'Conference B',
  'Open offices', 'Private offices', 'Break rooms', 'Hallways',
  'Stairwells', 'Elevator cabs', 'Loading dock', 'Window interior',
  'Storage', 'Mechanical', 'Server room', 'Mail room', 'Copy room',
  'Kitchen', 'Pantry', 'Gym', 'Pool area', 'Rooftop terrace',
  'Garage level 1', 'Garage level 2', 'Garage level 3', 'Bike storage',
  'Trash room', 'Recycling room', 'Loading bay 1', 'Loading bay 2',
  'Reception', 'Waiting area', 'Security desk', 'IT closet',
  'Electrical room', 'Boiler room', 'Pump room', 'Generator room',
  'Roof access', 'Penthouse', 'Executive suite', 'Board room',
  'Coffee bar', 'Phone booths', 'Wellness room', 'Nursing room',
  'Prayer room', 'Quiet room', 'Collaboration space',
];

function buildLineItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    description: `${AREA_NAMES[i % AREA_NAMES.length]} (Aug 2026)`,
    qtyX100: 100 + i * 15,
    rateCents: 5800,
    totalCents: (100 + i * 15) * 58,
    sortOrder: i,
  }));
}

const COUNTS = [17, 25, 50];
const outDir = join(__dirname, '..', '..', 'tmp', 'long-form');
mkdirSync(outDir, { recursive: true });

for (const n of COUNTS) {
  const lis = buildLineItems(n);
  const sub = lis.reduce((s, li) => s + li.totalCents, 0);
  const input = {
    ...BASE,
    lineItems: lis,
    subtotalCents: sub,
    totalCents: sub,
  };
  const bytes = await renderInvoiceLong(input);
  const pdfPath = join(outDir, `invoice-${String(n).padStart(2, '0')}items.pdf`);
  writeFileSync(pdfPath, bytes);
  console.log(`invoice ${n} items: ${bytes.length} bytes → ${pdfPath}`);
}

console.log(`\nWrote ${COUNTS.length} long-form invoice PDFs to ${outDir}`);
console.log(`Convert to PNG with:`);
console.log(`  for f in ${outDir}/*.pdf; do pdftocairo -png -r 144 "$f" "$f"; done`);
