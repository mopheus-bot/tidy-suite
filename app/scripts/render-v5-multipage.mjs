import { pdf } from '@react-pdf/renderer';
import React from 'react';
import { ProposalDocument, InvoiceDocument } from '../src/lib/pdf-v5.tsx';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { execSync } from 'node:child_process';

async function render(doc, outPath, baseName) {
  const stream = await pdf(doc).toBuffer();
  await pipeline(stream, createWriteStream(outPath));
  execSync(`pdftoppm -png -r 110 ${outPath} /Users/mo/Documents/tidy-software/tidy/tmp/pdf-review/after/${baseName}`);
  console.log(`done ${baseName}`);
}

// 50-item proposal
const items50 = Array.from({ length: 50 }, (_, i) => ({
  description: ['Lobby', 'Offices', 'Restrooms', 'Day porter', 'Conference A', 'Conference B', 'Open offices', 'Private offices', 'Break rooms', 'Hallways', 'Stairwells', 'Elevator cabs', 'Loading dock', 'Window interior', 'Storage', 'Mechanical'][i % 16] + ' ' + (i+1),
  task: 'general',
  sqft: 1000 + i * 100,
  hoursX100: 100 + i * 25,
  rateCentsPerHour: 5800,
  totalCents: 5800 + i * 1000,
  count: 1,
  freq: 'monthly',
}));

await render(
  React.createElement(ProposalDocument, {
    input: {
      proposalDate: '2026-08-10T00:00:00.000Z',
      preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
      customer: { name: 'Bayside Tower', address: '500 Bay St, San Francisco, CA' },
      lineItems: items50,
      totalCents: items50.reduce((s, i) => s + i.totalCents, 0),
    },
  }),
  '/Users/mo/Documents/tidy-software/tidy/tmp/pdf-review/after/proposal-50items-v5.pdf',
  'proposal-50items-v5',
);

// 16-item invoice
const items16 = Array.from({ length: 16 }, (_, i) => ({
  description: ['Lobby', 'Offices', 'Restrooms', 'Day porter', 'Conference A', 'Conference B', 'Open offices', 'Private offices', 'Break rooms', 'Hallways', 'Stairwells', 'Elevator cabs', 'Loading dock', 'Window interior', 'Storage', 'Mechanical'][i] + ' — nightly cleaning (Aug 2026)',
  task: 'general',
  sqft: 1000 + i * 100,
  hoursX100: 100 + i * 25,
  rateCentsPerHour: 5800,
  totalCents: 5800 + i * 1000,
  count: 1,
  freq: 'nightly',
}));

await render(
  React.createElement(InvoiceDocument, {
    input: {
      invoiceNumber: 'INV-2026-0001',
      invoiceDate: '2026-08-03T00:00:00.000Z',
      dueDate: '2026-09-03T00:00:00.000Z',
      status: 'sent',
      preparedBy: { name: 'Acme Cleaning Co.', contactEmail: 'hello@acme.example', contactPhone: '+1 555 0100' },
      customer: { name: 'Bayside Tower', contactName: 'Sarah Lin', address: '500 Bay St, San Francisco, CA', contactEmail: 'sarah@bayside.example', contactPhone: '+1 555 0150' },
      lineItems: items16,
      subtotalCents: items16.reduce((s, i) => s + i.totalCents, 0),
      totalCents: items16.reduce((s, i) => s + i.totalCents, 0),
    },
  }),
  '/Users/mo/Documents/tidy-software/tidy/tmp/pdf-review/after/invoice-16items-v5.pdf',
  'invoice-16items-v5',
);
