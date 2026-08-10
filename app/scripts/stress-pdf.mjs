import { renderBidProposal } from '../src/lib/pdf.ts';
import { writeFileSync } from 'node:fs';

const baseInput = {
  title: 'Big bid stress test',
  proposalDate: '2026-08-08T00:00:00.000Z',
  preparedBy: { name: 'Acme', contactEmail: 'hi@acme.test' },
  customer: { name: 'Big Co', address: 'NYC' },
  building: { name: 'Tower', sqft: 100000, segment: 'commercial' },
  profile: { name: 'Daytime', wagePerHourCents: 2250, overheadPct: 20, profitPct: 15, consumablesPerSqftCents: 2 },
  subtotals: { laborCents: 100000, consumablesCents: 50000, overheadCents: 30000, profitCents: 27000, perVisitCents: 207000, monthlyCents: 4554000 },
  visitsPerMonth: 22,
};

for (const n of [1, 5, 10, 20, 25, 30, 32, 35]) {
  const li = [];
  for (let i = 0; i < n; i++) {
    li.push({ description: `Area ${i + 1}`, task: 'general', sqft: 1000 + i * 100, hoursX100: 50 + i, rateCentsPerHour: 2250, totalCents: 2000 + i * 200 });
  }
  const input = { ...baseInput, lineItems: li };
  try {
    const bytes = await renderBidProposal(input);
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes);
    console.log(`  ${n} line items → ${doc.getPageCount()} page, ${bytes.byteLength} bytes`);
  } catch (e) {
    console.log(`  ${n} line items → ERROR: ${e.message}`);
  }
}
