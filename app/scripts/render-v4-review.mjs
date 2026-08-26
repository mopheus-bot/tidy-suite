/**
 * Renders the v4 master redesign for the two starter variants:
 *   - proposal-01items (the simplest proposal)
 *   - invoice-01items  (the simplest invoice)
 *
 * Outputs to `tmp/pdf-review/after/` as both PDF + PNG.
 *
 * Usage: `node app/scripts/render-v4-review.mjs`
 */

import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import {
  renderBidProposalV4,
  renderInvoiceV4,
} from '/Users/mo/Documents/tidy-software/tidy/app/src/lib/pdf-v4.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const OUT_DIR = join(__dirname, '..', '..', 'tmp', 'pdf-review', 'after');
mkdirSync(OUT_DIR, { recursive: true });

// =============================================================================
// proposal-01items
// =============================================================================

const proposalInput = {
  proposalDate: '2026-08-10T00:00:00.000Z',
  preparedBy: {
    name: 'Acme Cleaning Co.',
    contactEmail: 'hello@acme.example',
    contactPhone: '+1 555 0100',
  },
  customer: {
    name: 'Bayside Tower',
    address: '500 Bay St, San Francisco, CA',
  },
  lineItems: [
    {
      description: 'Lobby',
      task: 'general',
      sqft: 1000,
      hoursX100: 100,
      rateCentsPerHour: 5800,
      totalCents: 5800,
      count: 1,
      freq: 'per visit',
    },
  ],
  totalCents: 5800,
};

const proposalBytes = await renderBidProposalV4(proposalInput);
const proposalPath = join(OUT_DIR, 'proposal-01items-v4.pdf');
await import('node:fs').then(fs => fs.writeFileSync(proposalPath, proposalBytes));
console.log(`Wrote ${proposalPath} (${proposalBytes.length} bytes)`);

// =============================================================================
// invoice-01items
// =============================================================================

const invoiceInput = {
  invoiceNumber: 'INV-2026-0001',
  invoiceDate: '2026-08-03T00:00:00.000Z',
  dueDate: '2026-09-03T00:00:00.000Z',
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
    contactEmail: 'sarah@bayside.example',
    contactPhone: '+1 555 0150',
  },
  lineItems: [
    {
      description: 'Lobby — nightly cleaning (Aug 2026)',
      task: 'general',
      sqft: 1000,
      hoursX100: 100,
      rateCentsPerHour: 5800,
      totalCents: 5800,
      count: 1,
      freq: 'nightly',
    },
  ],
  subtotalCents: 5800,
  totalCents: 5800,
};

const invoiceBytes = await renderInvoiceV4(invoiceInput);
const invoicePath = join(OUT_DIR, 'invoice-01items-v4.pdf');
await import('node:fs').then(fs => fs.writeFileSync(invoicePath, invoiceBytes));
console.log(`Wrote ${invoicePath} (${invoiceBytes.length} bytes)`);

// =============================================================================
// Render PNGs from the PDFs
// =============================================================================

for (const pdfPath of [proposalPath, invoicePath]) {
  const baseName = pdfPath.replace('.pdf', '');
  execSync(`pdftoppm -png -r 110 "${pdfPath}" "${baseName}"`, { stdio: 'inherit' });
}
console.log('PNGs rendered.');
