/**
 * Seed script for building_templates (LLM-SHIFT-PLAN.md §Level 2).
 *
 * Writes a SQL file to /tmp/seed-building-templates.sql, then runs
 * `wrangler d1 execute` to apply it. Idempotent (INSERT OR REPLACE).
 *
 * Run:
 *   pnpm tsx scripts/seed-building-templates.ts            # local D1
 *   pnpm tsx scripts/seed-building-templates.ts --remote   # prod D1
 */
import { execSync } from 'child_process';
import { writeFileSync } from 'fs';

type AreaDefault = { name: string; pct: number; task: string; sort_order: number };
type Template = {
  segment: string;
  label: string;
  description: string;
  applies_to: 'commercial' | 'residential' | 'both';
  area_defaults: AreaDefault[];
  hint: string;
};

const TEMPLATES: Template[] = [
  {
    segment: 'office', label: 'Office',
    description: 'Standard commercial office — lobby, open work area, restrooms, conference rooms, break room, hallways.',
    applies_to: 'commercial',
    hint: '5 areas, sensible defaults, ~3,000 sqft each. Edit any cell after.',
    area_defaults: [
      { name: 'Lobby',        pct: 12, task: 'lobby',    sort_order: 0 },
      { name: 'Open office',  pct: 50, task: 'office',   sort_order: 1 },
      { name: 'Conference',   pct: 6,  task: 'office',   sort_order: 2 },
      { name: 'Restrooms',    pct: 6,  task: 'restroom', sort_order: 3 },
      { name: 'Break room',   pct: 6,  task: 'office',   sort_order: 4 },
      { name: 'Hallways',     pct: 20, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'medical', label: 'Medical-grade',
    description: 'Clinic or medical office — exam rooms dominate, plus reception, restrooms, offices, hallways.',
    applies_to: 'commercial',
    hint: '6 areas with restrooms sized for ADA compliance.',
    area_defaults: [
      { name: 'Lobby',         pct: 8,  task: 'lobby',    sort_order: 0 },
      { name: 'Exam rooms',    pct: 35, task: 'office',   sort_order: 1 },
      { name: 'Reception',     pct: 9,  task: 'office',   sort_order: 2 },
      { name: 'Restrooms',     pct: 8,  task: 'restroom', sort_order: 3 },
      { name: 'Offices',       pct: 20, task: 'office',   sort_order: 4 },
      { name: 'Hallways',      pct: 20, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'school', label: 'School',
    description: 'K-12 school — classrooms dominate, plus cafeteria, gym, restrooms, offices, hallways.',
    applies_to: 'commercial',
    hint: '6 areas sized for after-hours cleaning.',
    area_defaults: [
      { name: 'Classrooms',    pct: 45, task: 'office',   sort_order: 0 },
      { name: 'Cafeteria',     pct: 12, task: 'general',  sort_order: 1 },
      { name: 'Gym',           pct: 12, task: 'general',  sort_order: 2 },
      { name: 'Restrooms',     pct: 8,  task: 'restroom', sort_order: 3 },
      { name: 'Offices',       pct: 5,  task: 'office',   sort_order: 4 },
      { name: 'Hallways',      pct: 18, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'restaurant', label: 'Restaurant',
    description: 'Full-service restaurant — dining room, kitchen (heavy degrease), restrooms, bar, entry, storage.',
    applies_to: 'commercial',
    hint: '6 areas. Kitchen is high-cost — adjust the per-sqft rate if you charge extra for kitchen deep-clean.',
    area_defaults: [
      { name: 'Dining',        pct: 45, task: 'general',  sort_order: 0 },
      { name: 'Kitchen',       pct: 20, task: 'kitchen',  sort_order: 1 },
      { name: 'Bar',           pct: 10, task: 'general',  sort_order: 2 },
      { name: 'Restrooms',     pct: 8,  task: 'restroom', sort_order: 3 },
      { name: 'Entry',         pct: 7,  task: 'lobby',    sort_order: 4 },
      { name: 'Storage',       pct: 10, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'gym', label: 'Gym / Fitness',
    description: 'Gym or fitness center — workout floor dominates, plus locker rooms, restrooms, lobby, office, hallways.',
    applies_to: 'commercial',
    hint: '6 areas. Locker rooms need extra attention.',
    area_defaults: [
      { name: 'Workout floor', pct: 50, task: 'general',  sort_order: 0 },
      { name: 'Locker rooms',  pct: 15, task: 'restroom', sort_order: 1 },
      { name: 'Lobby',         pct: 10, task: 'lobby',    sort_order: 2 },
      { name: 'Office',        pct: 5,  task: 'office',   sort_order: 3 },
      { name: 'Restrooms',     pct: 5,  task: 'restroom', sort_order: 4 },
      { name: 'Hallways',      pct: 15, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'bank', label: 'Bank',
    description: 'Bank branch — teller area + offices + vault, plus lobby, restrooms, hallways.',
    applies_to: 'commercial',
    hint: '6 areas. Vault is a one-time monthly deep clean.',
    area_defaults: [
      { name: 'Lobby',         pct: 15, task: 'lobby',    sort_order: 0 },
      { name: 'Teller',        pct: 20, task: 'office',   sort_order: 1 },
      { name: 'Offices',       pct: 25, task: 'office',   sort_order: 2 },
      { name: 'Vault',         pct: 5,  task: 'general',  sort_order: 3 },
      { name: 'Restrooms',     pct: 5,  task: 'restroom', sort_order: 4 },
      { name: 'Hallways',      pct: 30, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'church', label: 'Church',
    description: 'Church or worship space — sanctuary dominates, plus fellowship hall, restrooms, kitchen, offices, hallways.',
    applies_to: 'commercial',
    hint: '6 areas. Sanctuary often cleaned once a week.',
    area_defaults: [
      { name: 'Sanctuary',     pct: 50, task: 'general',  sort_order: 0 },
      { name: 'Fellowship',    pct: 20, task: 'general',  sort_order: 1 },
      { name: 'Kitchen',       pct: 8,  task: 'kitchen',  sort_order: 2 },
      { name: 'Restrooms',     pct: 5,  task: 'restroom', sort_order: 3 },
      { name: 'Offices',       pct: 7,  task: 'office',   sort_order: 4 },
      { name: 'Hallways',      pct: 10, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'coworking', label: 'Co-working',
    description: 'Co-working space — open desks dominate, plus phone booths, meeting rooms, kitchen, restrooms, hallways.',
    applies_to: 'commercial',
    hint: '6 areas. Phone booths need daily attention.',
    area_defaults: [
      { name: 'Open desks',     pct: 50, task: 'office',   sort_order: 0 },
      { name: 'Meeting rooms',  pct: 15, task: 'office',   sort_order: 1 },
      { name: 'Phone booths',   pct: 5,  task: 'office',   sort_order: 2 },
      { name: 'Kitchen',        pct: 12, task: 'kitchen',  sort_order: 3 },
      { name: 'Restrooms',      pct: 8,  task: 'restroom', sort_order: 4 },
      { name: 'Hallways',       pct: 10, task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'apartments', label: 'Apartments (common areas)',
    description: 'Apartment building common areas — hallways dominate, plus lobby, restrooms, laundry, trash room, stairs.',
    applies_to: 'residential',
    hint: '6 areas sized for multi-floor residential. Individual units not included.',
    area_defaults: [
      { name: 'Hallways',   pct: 35, task: 'general',  sort_order: 0 },
      { name: 'Stairs',     pct: 30, task: 'general',  sort_order: 1 },
      { name: 'Lobby',      pct: 10, task: 'lobby',    sort_order: 2 },
      { name: 'Laundry',    pct: 8,  task: 'general',  sort_order: 3 },
      { name: 'Trash',      pct: 7,  task: 'general',  sort_order: 4 },
      { name: 'Restrooms',  pct: 10, task: 'restroom', sort_order: 5 },
    ],
  },
  {
    segment: 'daycare', label: 'Daycare',
    description: 'Daycare or preschool — classrooms dominate, plus restrooms, play area, kitchen, office, hallways.',
    applies_to: 'commercial',
    hint: '6 areas. Play area often needs daily sanitization.',
    area_defaults: [
      { name: 'Classrooms',  pct: 50, task: 'office',   sort_order: 0 },
      { name: 'Play area',   pct: 25, task: 'general',  sort_order: 1 },
      { name: 'Restrooms',   pct: 8,  task: 'restroom', sort_order: 2 },
      { name: 'Kitchen',     pct: 8,  task: 'kitchen',  sort_order: 3 },
      { name: 'Office',      pct: 4,  task: 'office',   sort_order: 4 },
      { name: 'Hallways',    pct: 5,  task: 'general',  sort_order: 5 },
    ],
  },
  {
    segment: 'residential_single', label: 'Residential (single home)',
    description: 'Single-family home — bedrooms dominate, plus bathrooms, kitchen, living areas, office, hallways.',
    applies_to: 'residential',
    hint: '6 areas sized for a typical 2,500 sqft home.',
    area_defaults: [
      { name: 'Bedrooms',  pct: 35, task: 'general', sort_order: 0 },
      { name: 'Bathrooms', pct: 10, task: 'restroom', sort_order: 1 },
      { name: 'Kitchen',   pct: 10, task: 'kitchen', sort_order: 2 },
      { name: 'Living',    pct: 25, task: 'general', sort_order: 3 },
      { name: 'Office',    pct: 5,  task: 'office',  sort_order: 4 },
      { name: 'Hallways',  pct: 15, task: 'general', sort_order: 5 },
    ],
  },
];

function esc(s: string): string {
  return s.replace(/'/g, "''");
}

async function main() {
  const isRemote = process.argv.includes('--remote');
  const target = isRemote ? 'REMOTE' : 'local';
  const sqlPath = `/tmp/seed-building-templates-${isRemote ? 'remote' : 'local'}.sql`;

  let sql = `-- Seed building_templates (${target} D1, ${TEMPLATES.length} templates). Idempotent (INSERT OR REPLACE).\n\n`;
  for (const t of TEMPLATES) {
    const ad = JSON.stringify(t.area_defaults).replace(/'/g, "''");
    sql += `INSERT OR REPLACE INTO building_templates (segment, label, description, applies_to, area_defaults, hint, created_at, updated_at) VALUES ('${esc(t.segment)}', '${esc(t.label)}', '${esc(t.description)}', '${t.applies_to}', '${ad}', '${esc(t.hint)}', unixepoch() * 1000, unixepoch() * 1000);\n`;
  }
  writeFileSync(sqlPath, sql);
  console.log(`[seed-building-templates] Wrote ${sqlPath} (${TEMPLATES.length} rows).`);

  const flag = isRemote ? ' --remote' : '';
  const cmd = `npx wrangler d1 execute tidy-prod${flag} --file=${sqlPath}`;
  console.log(`[seed-building-templates] Running: ${cmd}`);
  execSync(cmd, { stdio: 'inherit' });
  console.log(`[seed-building-templates] Done. ${TEMPLATES.length} templates applied to ${target} D1.`);
}

main().catch((err) => {
  console.error('[seed-building-templates] FAILED:', err);
  process.exit(1);
});
