#!/usr/bin/env node
/**
 * Build a custom lead list from Apollo.io.
 *
 * Usage:
 *   pnpm exec tsx scripts/build-lead-list.ts \
 *     --titles "Owner,President,CEO" \
 *     --states "FL,GA,NC" \
 *     --industries "janitorial,cleaning" \
 *     --min-employees 1 --max-employees 25 \
 *     --out app/data/leads-$(date +%F).csv
 *
 * Or via env vars:
 *   APOLLO_API_KEY=... pnpm exec tsx scripts/build-lead-list.ts
 *
 * Free-tier awareness: 50 credits per search. One run = 1 search
 * (we cap at 500 results = 5 pages × 100 = 5 credits, since each page
 * is a separate call). 10K credits/month = 200 lead-list builds.
 *
 * The output is a CSV with one row per person. The TidySuite team can
 * import it into HubSpot (manually) or pipe it into a HubSpot
 * upload flow. The cross-reference against existing HubSpot contacts
 * happens in scripts/cross-reference-hubspot.ts (separate concern;
 * requires the HubSpot wrapper + access to the same portal).
 *
 * Note: this is a Node script, not a Worker route. It runs locally
 * (or in any Node-compatible runtime). It does NOT deploy.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { searchPeople, bucketFromSeniority, type ApolloPerson } from '../src/lib/apollo';

type Args = {
  titles: string[];
  states: string[];
  industries: string[];
  minEmployees: number;
  maxEmployees: number;
  out: string;
  maxPages: number;
};

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const get = (name: string, fallback?: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return fallback;
    return argv[i + 1];
  };
  const titles = (get('titles', 'Owner,President,CEO,Managing Member') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const states = (get('states', 'FL,GA,NC,SC,TN,AL') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const industries = (get('industries', 'janitorial,cleaning,janitorial services') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const minEmployees = parseInt(get('min-employees', '1') ?? '1', 10);
  const maxEmployees = parseInt(get('max-employees', '25') ?? '25', 10);
  const out = get('out', `app/data/leads-${new Date().toISOString().slice(0, 10)}.csv`) ?? '';
  const maxPages = parseInt(get('max-pages', '5') ?? '5', 10);

  if (titles.length === 0) {
    console.error('error: --titles is required (comma-separated, e.g. "Owner,President")');
    process.exit(2);
  }
  if (!process.env.APOLLO_API_KEY) {
    console.error('error: APOLLO_API_KEY env var is required (or set in keys.txt)');
    process.exit(2);
  }
  return { titles, states, industries, minEmployees, maxEmployees, out, maxPages };
}

function escapeCsv(s: string | null | undefined): string {
  if (s === null || s === undefined) return '';
  const str = String(s);
  if (/[",\n\r]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function toCsv(people: ApolloPerson[]): string {
  const headers = [
    'apollo_id',
    'first_name',
    'last_name',
    'name',
    'title',
    'seniority_bucket',
    'email',
    'city',
    'state',
    'country',
    'org_id',
    'org_name',
    'org_industry',
    'org_employee_count',
    'org_revenue',
  ];
  const lines = [headers.join(',')];
  for (const p of people) {
    lines.push(
      [
        p.id,
        escapeCsv(p.firstName),
        escapeCsv(p.lastName),
        escapeCsv(p.name),
        escapeCsv(p.title),
        bucketFromSeniority(p.seniority),
        escapeCsv(p.email),
        escapeCsv(p.city),
        escapeCsv(p.state),
        escapeCsv(p.country),
        escapeCsv(p.organizationId),
        escapeCsv(p.organizationName),
        escapeCsv(p.organizationIndustry),
        p.organizationEmployeeCount ?? '',
        escapeCsv(p.organizationRevenue),
      ].join(',')
    );
  }
  return lines.join('\n') + '\n';
}

async function main() {
  const args = parseArgs();
  console.log(`Building lead list:`);
  console.log(`  titles:    ${args.titles.join(', ')}`);
  console.log(`  states:    ${args.states.join(', ')}`);
  console.log(`  industries: ${args.industries.join(', ')}`);
  console.log(`  employees: ${args.minEmployees}–${args.maxEmployees}`);
  console.log(`  max pages: ${args.maxPages} (${args.maxPages * 100} max results)`);
  console.log(`  output:    ${args.out}`);
  console.log();

  const env = { APOLLO_API_KEY: process.env.APOLLO_API_KEY! };
  const personLocations = args.states.map((state) => ({ state, country: 'United States' }));

  const people = await searchPeople(
    env,
    {
      personTitles: args.titles,
      personLocations,
      industries: args.industries,
      employeeMin: args.minEmployees,
      employeeMax: args.maxEmployees,
      perPage: 100,
    },
    args.maxPages
  );

  // Bucket counts for the summary.
  const buckets: Record<string, number> = {};
  for (const p of people) {
    const b = bucketFromSeniority(p.seniority);
    buckets[b] = (buckets[b] ?? 0) + 1;
  }

  // Dedupe by email (Apollo can return duplicates across pages).
  const seen = new Set<string>();
  const deduped = people.filter((p) => {
    if (!p.email) return false;
    if (seen.has(p.email)) return false;
    seen.add(p.email);
    return true;
  });

  const csv = toCsv(deduped);
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, csv, 'utf-8');

  console.log(`Results:`);
  console.log(`  raw results:    ${people.length}`);
  console.log(`  deduped (email): ${deduped.length}`);
  console.log(`  by seniority:    ${Object.entries(buckets).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`  CSV written:     ${args.out}`);
  console.log();
  console.log(`Next step: review the CSV, then pipe to HubSpot.`);
  console.log(`(cross-reference against existing HubSpot contacts happens in scripts/cross-reference-hubspot.ts)`);
}

main().catch((err) => {
  console.error('failed:', err);
  process.exit(1);
});
