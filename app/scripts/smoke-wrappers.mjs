/**
 * Smoke test for the PDF wrappers (renderBidProposalV5, renderInvoiceV5).
 * Renders one proposal and one invoice, verifies the output is a valid PDF.
 */
import { writeFileSync } from 'node:fs';
import {
  renderBidProposalV5,
  renderInvoiceV5,
} from '../src/lib/pdf-archive.tsx';

const proposalBytes = await renderBidProposalV5({
  title: 'Smoke Test Proposal',
  proposalDate: '2026-08-25T00:00:00.000Z',
  preparedBy: { name: 'Smoke Test Co.', contactEmail: 'smoke@test.example' },
  customer: { name: 'Acme Customer', address: '100 Main St' },
  lineItems: [
    { description: 'Lobby', sqft: 1000, hoursX100: 100, rateCentsPerHour: 5800, totalCents: 5800, count: 1, freq: 'per visit' },
    { description: 'Offices', sqft: 1500, hoursX100: 150, rateCentsPerHour: 5800, totalCents: 8700, count: 1, freq: 'per visit' },
  ],
  totalCents: 14500,
});

const proposalHeader = String.fromCharCode(...proposalBytes.slice(0, 4));
console.log(`proposal: ${proposalBytes.length} bytes, starts with: ${JSON.stringify(proposalHeader)}`);
if (!proposalHeader.startsWith('%PDF')) {
  console.error('FAIL: proposal output is not a valid PDF');
  process.exit(1);
}
writeFileSync('/tmp/smoke-proposal.pdf', proposalBytes);

const invoiceBytes = await renderInvoiceV5({
  invoiceNumber: 'INV-SMOKE-001',
  invoiceDate: '2026-08-25T00:00:00.000Z',
  dueDate: '2026-09-25T00:00:00.000Z',
  status: 'sent',
  preparedBy: { name: 'Smoke Test Co.' },
  customer: { name: 'Acme Customer', contactName: 'Test', address: '100 Main St' },
  lineItems: [
    { description: 'Lobby', qtyX100: 100, rateCents: 5800, totalCents: 5800 },
    { description: 'Offices', qtyX100: 150, rateCents: 5800, totalCents: 8700 },
  ],
  subtotalCents: 14500,
  totalCents: 14500,
});

const invoiceHeader = String.fromCharCode(...invoiceBytes.slice(0, 4));
console.log(`invoice: ${invoiceBytes.length} bytes, starts with: ${JSON.stringify(invoiceHeader)}`);
if (!invoiceHeader.startsWith('%PDF')) {
  console.error('FAIL: invoice output is not a valid PDF');
  process.exit(1);
}
writeFileSync('/tmp/smoke-invoice.pdf', invoiceBytes);

console.log('SMOKE OK: both wrappers produce valid PDFs');
