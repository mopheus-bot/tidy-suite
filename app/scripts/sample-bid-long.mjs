/**
 * Edge-case samples for the multi-page (long-form) proposal renderer.
 * Captures what happens at 17, 25, and 50 items — the cases the v3
 * one-page template throws on.
 *
 * Run: `node scripts/sample-bid-long.mjs`
 * Writes `tmp/long-form/bid-{17,25,50}items.pdf` + `-1.png`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Import the long-form renderer. We can't import the .ts directly,
// so we use a tsx-style import via the same path the edge-cases script uses.
const pdfPath = '/Users/mo/Documents/tidy-software/tidy/app/src/lib/pdf.ts';
const { renderBidProposalLong } = await import(pdfPath);

const BASE = {
  proposalDate: '2026-08-11T00:00:00.000Z',
  preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
  customer: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
  building: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
};

const AREA_NAMES = [
  'Lobby', 'Offices', 'Restrooms', 'Day porter', 'Conference A', 'Conference B',
  'Open offices', 'Private offices', 'Break rooms', 'Hallways', 'Stairwells',
  'Elevator cabs', 'Loading dock', 'Window interior', 'Storage', 'Mechanical',
  'Server room', 'Mail room', 'Copy room', 'Kitchen', 'Pantry', 'Gym',
  'Pool area', 'Rooftop terrace', 'Garage level 1', 'Garage level 2', 'Garage level 3',
  'Bike storage', 'Trash room', 'Recycling room', 'Loading bay 1', 'Loading bay 2',
  'Reception', 'Waiting area', 'Security desk', 'IT closet', 'Electrical room',
  'Boiler room', 'Pump room', 'Generator room', 'Roof access', 'Penthouse',
  'Executive suite', 'Board room', 'Coffee bar', 'Phone booths', 'Wellness room',
  'Nursing room', 'Prayer room', 'Quiet room', 'Collaboration space',
];

function buildLineItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    description: AREA_NAMES[i % AREA_NAMES.length],
    task: 'general',
    sqft: 800 + i * 50,
    hoursX100: 100 + i * 15,
    rateCentsPerHour: 5800,
    totalCents: (100 + i * 15) * 58,
    count: 1,
    freq: i % 5 === 4 ? 'per visit' : 'monthly',
  }));
}

const COUNTS = [17, 25, 50];
const outDir = join(__dirname, '..', '..', 'tmp', 'long-form');
mkdirSync(outDir, { recursive: true });

for (const n of COUNTS) {
  const lis = buildLineItems(n);
  const monthlyCents = lis.reduce((s, li) => s + li.totalCents, 0);
  const input = {
    ...BASE,
    lineItems: lis,
    subtotals: { laborCents: 0, consumablesCents: 0, overheadCents: 0, profitCents: 0, perVisitCents: 0, monthlyCents },
  };
  const bytes = await renderBidProposalLong(input);
  const pdfPath = join(outDir, `bid-${String(n).padStart(2, '0')}items.pdf`);
  writeFileSync(pdfPath, bytes);
  console.log(`bid ${n} items: ${bytes.length} bytes → ${pdfPath}`);
}

console.log(`\nWrote ${COUNTS.length} long-form proposal PDFs to ${outDir}`);
console.log(`Convert to PNG with:`);
console.log(`  for f in ${outDir}/*.pdf; do pdftocairo -png -r 144 "$f" "$f"; done`);
