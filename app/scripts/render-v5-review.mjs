/**
 * Renders the v5 master redesign (React-PDF) for the two starter variants:
 *   - proposal-01items (the simplest proposal)
 *   - invoice-01items  (the simplest invoice)
 *
 * Outputs to `tmp/pdf-review/after/` as both PDF + PNG.
 *
 * Usage: `node --experimental-strip-types app/scripts/render-v5-review.mjs`
 */

import { mkdirSync, createWriteStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { pdf } from '@react-pdf/renderer';
import React from 'react';
import {
  ProposalDocument,
  InvoiceDocument,
} from '/Users/mo/Documents/tidy-software/tidy/app/src/lib/pdf-v5.tsx';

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

const proposalStream = await pdf(React.createElement(ProposalDocument, { input: proposalInput })).toBuffer();
const proposalPath = join(OUT_DIR, 'proposal-01items-v5.pdf');
await pipeline(proposalStream, createWriteStream(proposalPath));
console.log(`Wrote ${proposalPath}`);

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

const invoiceStream = await pdf(React.createElement(InvoiceDocument, { input: invoiceInput })).toBuffer();
const invoicePath = join(OUT_DIR, 'invoice-01items-v5.pdf');
await pipeline(invoiceStream, createWriteStream(invoicePath));
console.log(`Wrote ${invoicePath}`);

// =============================================================================
// Render PNGs
// =============================================================================

for (const pdfPath of [proposalPath, invoicePath]) {
  const baseName = pdfPath.replace('.pdf', '');
  execSync(`pdftoppm -png -r 110 "${pdfPath}" "${baseName}"`, { stdio: 'inherit' });
}
console.log('PNGs rendered.');
