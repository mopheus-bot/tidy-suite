import { renderBidProposal } from '../src/lib/pdf.ts';
import { writeFileSync } from 'node:fs';

const input = {
  title: 'Tower B — Q3 nightly',
  coverSubtitle: 'Q3 2026 refresh',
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
    { description: 'Lobby',                 task: 'lobby',     sqft: 3000, hoursX100: 100, rateCentsPerHour: 2250, totalCents: 8250 },
    { description: 'Open office — floor 2', task: 'office',    sqft: 6000, hoursX100: 240, rateCentsPerHour: 2250, totalCents: 17400 },
    { description: 'Open office — floor 3', task: 'office',    sqft: 6000, hoursX100: 240, rateCentsPerHour: 2250, totalCents: 17400 },
    { description: 'Open office — floor 4', task: 'office',    sqft: 6000, hoursX100: 240, rateCentsPerHour: 2250, totalCents: 17400 },
    { description: 'Restrooms — floor 2',   task: 'restroom',  sqft: 500,  hoursX100: 60,  rateCentsPerHour: 2250, totalCents: 2310 },
    { description: 'Restrooms — floor 3',   task: 'restroom',  sqft: 500,  hoursX100: 60,  rateCentsPerHour: 2250, totalCents: 2310 },
    { description: 'Restrooms — floor 4',   task: 'restroom',  sqft: 500,  hoursX100: 60,  rateCentsPerHour: 2250, totalCents: 2310 },
    { description: 'Break room — floor 3',  task: 'breakroom', sqft: 400,  hoursX100: 45,  rateCentsPerHour: 2250, totalCents: 1733 },
    { description: 'Elevator cabs (4)',     task: 'elevator',  sqft: 200,  hoursX100: 30,  rateCentsPerHour: 2250, totalCents: 1155 },
    { description: 'Stairwells',            task: 'stairwell', sqft: 800,  hoursX100: 80,  rateCentsPerHour: 2250, totalCents: 3080 },
  ],
  subtotals: {
    laborCents: 73858,
    consumablesCents: 50000,
    overheadCents: 24771,
    profitCents: 22294,
    perVisitCents: 170923,
    monthlyCents: 3760306,
  },
  visitsPerMonth: 22,
};

const bytes = await renderBidProposal(input);
writeFileSync('/tmp/tidy-proposal-sample.pdf', bytes);
const text = new TextDecoder('latin1').decode(bytes);
// Count pages by counting /Type /Page (not /Pages) markers.
const pageMatches = text.match(/\/Type\s*\/Page[^s]/g) || [];
console.log('PDF size:', bytes.byteLength, 'bytes');
console.log('Estimated page count:', pageMatches.length);
console.log('Sample written to: /tmp/tidy-proposal-sample.pdf');
