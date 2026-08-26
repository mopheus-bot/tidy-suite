/**
 * Renders all 22 v5 master variants:
 *   - 8 proposal edge-cases (1, 4, 5, 8, 9, 12, 13, 16 items)
 *   - 8 invoice edge-cases (1, 4, 5, 8, 9, 12, 13, 16 items)
 *   - 3 bid long-form (17, 25, 50 items)
 *   - 3 invoice long-form (17, 25, 50 items)
 *
 * Outputs to `tmp/pdf-review/v5/` as PDFs.
 * Usage: `pnpm exec tsx scripts/render-v5-all.mjs`
 */

import { pdf } from '@react-pdf/renderer';
import React from 'react';
import { ProposalDocument, InvoiceDocument, ContractDocument } from '../src/lib/pdf-v5.tsx';
import { createWriteStream, mkdirSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const OUT_DIR = join(__dirname, '..', '..', 'tmp', 'pdf-review', 'v5');
mkdirSync(OUT_DIR, { recursive: true });

const ITEM_NAMES = [
  'Lobby', 'Offices', 'Restrooms', 'Day porter', 'Conference A', 'Conference B',
  'Open offices', 'Private offices', 'Break rooms', 'Hallways', 'Stairwells',
  'Elevator cabs', 'Loading dock', 'Window interior', 'Storage', 'Mechanical',
  'Mail room', 'Server room', 'Pantry', 'Kitchen', 'Gym', 'Pool area',
  'Rooftop terrace', 'Garage level 1', 'Copy room',
];

function makeProposalItem(i, freq) {
  return {
    description: ITEM_NAMES[i % ITEM_NAMES.length],
    task: 'general',
    sqft: 1000 + i * 100,
    hoursX100: 100 + i * 25,
    rateCentsPerHour: 5800,
    totalCents: 5800 + i * 1000,
    count: 1,
    freq,
  };
}

function makeInvoiceItem(i) {
  return {
    description: `${ITEM_NAMES[i % ITEM_NAMES.length]} — nightly cleaning (Aug 2026)`,
    task: 'general',
    sqft: 1000 + i * 100,
    hoursX100: 100 + i * 25,
    rateCentsPerHour: 5800,
    totalCents: 5800 + i * 1000,
    count: 1,
    freq: 'nightly',
  };
}

async function render(doc, pdfPath) {
  const stream = await pdf(doc).toBuffer();
  await pipeline(stream, createWriteStream(pdfPath));
}

async function main() {
  const COUNTS = [1, 4, 5, 8, 9, 12, 13, 16];
  const LONG_COUNTS = [17, 25, 50];

  // Proposal edge-cases
  for (const n of COUNTS) {
    const items = Array.from({ length: n }, (_, i) => makeProposalItem(i, i % 3 === 0 ? 'per visit' : 'monthly'));
    const totalCents = items.reduce((s, i) => s + i.totalCents, 0);
    await render(
      React.createElement(ProposalDocument, {
        input: {
          proposalDate: '2026-08-10T00:00:00.000Z',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
          customer: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
          lineItems: items,
          totalCents,
        },
      }),
      join(OUT_DIR, `proposal-${n.toString().padStart(2, '0')}items-v5.pdf`),
    );
    console.log(`proposal-${n}items`);
  }

  // Invoice edge-cases
  for (const n of COUNTS) {
    const items = Array.from({ length: n }, (_, i) => makeInvoiceItem(i));
    const totalCents = items.reduce((s, i) => s + i.totalCents, 0);
    await render(
      React.createElement(InvoiceDocument, {
        input: {
          invoiceNumber: 'INV-2026-0001',
          invoiceDate: '2026-08-03T00:00:00.000Z',
          dueDate: '2026-09-03T00:00:00.000Z',
          status: 'sent',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
          customer: { name: 'Bayside Tower', contactName: 'Sarah Lin', address: '500 Bay St, San Francisco, CA', contactEmail: 'sarah@bayside.example', contactPhone: '+1 555 0150' },
          lineItems: items,
          subtotalCents: totalCents,
          totalCents,
        },
      }),
      join(OUT_DIR, `invoice-${n.toString().padStart(2, '0')}items-v5.pdf`),
    );
    console.log(`invoice-${n}items`);
  }

  // Long-form (proposal + invoice) for 17, 25, 50
  for (const n of LONG_COUNTS) {
    const items = Array.from({ length: n }, (_, i) => makeProposalItem(i, 'monthly'));
    const totalCents = items.reduce((s, i) => s + i.totalCents, 0);
    await render(
      React.createElement(ProposalDocument, {
        input: {
          proposalDate: '2026-08-10T00:00:00.000Z',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
          customer: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
          lineItems: items,
          totalCents,
        },
      }),
      join(OUT_DIR, `proposal-${n}items-v5.pdf`),
    );
    console.log(`proposal-${n}items (long)`);
  }

  for (const n of LONG_COUNTS) {
    const items = Array.from({ length: n }, (_, i) => makeInvoiceItem(i));
    const totalCents = items.reduce((s, i) => s + i.totalCents, 0);
    await render(
      React.createElement(InvoiceDocument, {
        input: {
          invoiceNumber: 'INV-2026-0001',
          invoiceDate: '2026-08-03T00:00:00.000Z',
          dueDate: '2026-09-03T00:00:00.000Z',
          status: 'sent',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
          customer: { name: 'Bayside Tower', contactName: 'Sarah Lin', address: '500 Bay St, San Francisco, CA', contactEmail: 'sarah@bayside.example', contactPhone: '+1 555 0150' },
          lineItems: items,
          subtotalCents: totalCents,
          totalCents,
        },
      }),
      join(OUT_DIR, `invoice-${n}items-v5.pdf`),
    );
    console.log(`invoice-${n}items (long)`);
  }

  // Contract edge-cases (scope bullets, not line items)
  for (const n of COUNTS) {
    const scopeLines = Array.from({ length: n }, (_, i) =>
      `${ITEM_NAMES[i % ITEM_NAMES.length]} — ${['nightly', 'weekly', 'biweekly', 'monthly'][i % 4]} cleaning service`,
    );
    await render(
      React.createElement(ContractDocument, {
        input: {
          contractNumber: `CON-2026-0001`,
          effectiveDate: '2026-08-15T00:00:00.000Z',
          endDate: '2027-08-14T00:00:00.000Z',
          termLength: '12 months',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100', address: '100 Main St, San Francisco, CA' },
          customer: { name: 'Bayside Tower', contactName: 'Sarah Lin', address: '500 Bay St, San Francisco, CA', contactEmail: 'sarah@bayside.example', contactPhone: '+1 555 0150' },
          scopeLines,
          totalCents: 5800 * n,
        },
      }),
      join(OUT_DIR, `contract-${n.toString().padStart(2, '0')}scope-v5.pdf`),
    );
    console.log(`contract-${n}scope`);
  }

  // Contract long-form (17, 25, 50)
  for (const n of LONG_COUNTS) {
    const scopeLines = Array.from({ length: n }, (_, i) =>
      `${ITEM_NAMES[i % ITEM_NAMES.length]} — ${['nightly', 'weekly', 'biweekly', 'monthly'][i % 4]} cleaning service`,
    );
    await render(
      React.createElement(ContractDocument, {
        input: {
          contractNumber: `CON-2026-0001`,
          effectiveDate: '2026-08-15T00:00:00.000Z',
          endDate: '2027-08-14T00:00:00.000Z',
          termLength: '12 months',
          preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100', address: '100 Main St, San Francisco, CA' },
          customer: { name: 'Bayside Tower', contactName: 'Sarah Lin', address: '500 Bay St, San Francisco, CA', contactEmail: 'sarah@bayside.example', contactPhone: '+1 555 0150' },
          scopeLines,
          totalCents: 5800 * n,
        },
      }),
      join(OUT_DIR, `contract-${n}scope-v5.pdf`),
    );
    console.log(`contract-${n}scope (long)`);
  }

  console.log(`all 33 rendered (22 proposal+invoice + 11 contract)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
