#!/usr/bin/env -S npx tsx
/**
 * v2 M2+ H4.4 (2026-08-17) — CI guard for raw org-scoped queries.
 *
 * Per DB-HARDEN.md §4 (H4 — queryByOrg + CI guard, RLS-lite at the app
 * layer). The H4.1 helpers (queryByOrg/updateByOrg/deleteByOrg) are
 * the primary defense. This guard is the secondary defense: it
 * statically scans the codebase for raw `db.select/update/delete`
 * calls on org-scoped tables and fails the build if any are found
 * outside the allowlist.
 *
 * What this script does:
 *   1. Walks every `.ts` file in `src/routes/` and `src/lib/`
 *      (excluding `__tests__/` dirs + the `db-safety.ts` helper file
 *      itself).
 *   2. For each file, scans line-by-line + multi-line patterns for
 *      raw Drizzle calls:
 *        - `db.select().from(schema.X)` (raw SELECT)
 *        - `db.update(schema.X)` (raw UPDATE)
 *        - `db.delete(schema.X)` (raw DELETE)
 *      (Not `queryByOrg/updateByOrg/deleteByOrg` — those are the
 *      helper calls and the chained `.from(schema.X)` after them
 *      is fine.)
 *   3. For each raw query, checks if the table is in
 *      ALLOWED_RAW_TABLES. If yes → PASS. If no → FAIL.
 *   4. Prints a summary to stdout. Exits 0 on pass, 1 on fail.
 *
 * What is in ALLOWED_RAW_TABLES and why:
 *   - `schema.areas` — indirectly org-scoped via buildingId
 *   - `schema.bidLineItems` — indirectly org-scoped via bidId
 *   - `schema.invoiceLineItems` — indirectly org-scoped via invoiceId
 *   - `schema.payments` — indirectly org-scoped via invoiceId
 *   - `schema.user` — not org-scoped (the user table is global)
 *
 *   These tables have no `orgId` column, so the queryByOrg helper's
 *   TS type constraint makes them a compile error. They MUST be
 *   accessed via raw queries, with the orgId filter applied
 *   indirectly (e.g. via a JOIN to the parent org-scoped table).
 *
 *   If you need to add a new table to this allowlist, you should
 *   also add a code comment explaining WHY (the indirect-scoping
 *   reason + the parent relationship). The CI guard will then
 *   allow it.
 *
 * Usage:
 *   pnpm lint:queries
 *   # or
 *   node --import tsx scripts/ci-guard-raw-queries.ts
 *
 * Exit codes:
 *   0 — no raw queries on non-allowed tables (PASS)
 *   1 — at least one raw query on a non-allowed table (FAIL)
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- Config ----------------------------------------------------------------

// Tables that legitimately have raw queries (indirectly-scoped or
// non-scoped). Adding a table here means: "this table cannot use
// the queryByOrg helper because it has no orgId column, and the
// orgId filter is enforced via a different mechanism (typically a
// JOIN to a parent org-scoped table)."
const ALLOWED_RAW_TABLES: ReadonlySet<string> = new Set([
  'schema.areas',             // indirectly scoped via buildingId → buildings.orgId
  'schema.bidLineItems',      // indirectly scoped via bidId → bids.orgId
  'schema.invoiceLineItems',  // indirectly scoped via invoiceId → invoices.orgId
  'schema.payments',          // indirectly scoped via invoiceId → invoices.orgId
  'schema.user',              // not org-scoped at all
]);

// Files to exclude from the scan (the helper definition itself + any
// generated / vendored code).
const EXCLUDED_FILES: ReadonlySet<string> = new Set([
  'src/lib/db-safety.ts',     // the helper definitions (intentionally raw)
]);

// Directories to scan.
const SCAN_DIRS = ['src/routes', 'src/lib'] as const;

// The repo root (parent of app/).
// ESM doesn't have __dirname, so derive it from import.meta.url.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

// ---- Scan logic -------------------------------------------------------------

type RawQueryHit = {
  file: string;
  line: number;
  rawLine: string;
  table: string;
  kind: 'select' | 'update' | 'delete';
};

function walkTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      // Skip test directories
      if (entry === '__tests__' || entry === '__tests__-app') continue;
      out.push(...walkTsFiles(fullPath));
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Scans a single file for raw queries. Handles multi-line patterns:
 *   db.select()
 *     .from(schema.X)   // <- this is the call site
 *   .where(...);
 *
 * Returns an array of hits (one per raw query found).
 */
function scanFile(filePath: string): RawQueryHit[] {
  const src = readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  const hits: RawQueryHit[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Skip comments
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

    // Pattern 1: `db.select().from(schema.X)` on a single line
    // Examples: `await db.select().from(schema.bids).where(...);`
    //           `db.select().from(schema.bids).where(...);`
    {
      const m = line.match(/(?:await\s+)?db\.select\(\)\.from\(schema\.(\w+)\)/);
      if (m) {
        // Make sure this is NOT a helper call. Helper calls look like
        // `queryByOrg(db, schema.bids, orgId).where(eq(...))` — they
        // do NOT have `db.` prefix. The regex above already requires
        // `db.`, so this is always a raw call.
        const table = 'schema.' + m[1]!;
        hits.push({ file: filePath, line: i + 1, rawLine: line, table, kind: 'select' });
        continue; // don't double-count this line
      }
    }

    // Pattern 2: `db.update(schema.X)` or `db.delete(schema.X)` on a single line
    {
      const m = line.match(/(?:await\s+)?db\.(update|delete)\(schema\.(\w+)\)/);
      if (m) {
        const table = 'schema.' + m[2]!;
        const kind = m[1] as 'update' | 'delete';
        hits.push({ file: filePath, line: i + 1, rawLine: line, table, kind });
        continue;
      }
    }

    // Pattern 3 (multi-line): `db.select()` on its own line, with
    // `.from(schema.X)` on one of the next 3 lines.
    {
      const m = line.match(/(?:await\s+)?db\.select\(\)/);
      if (m) {
        // Look at the next 3 lines for `.from(schema.X)`
        for (let j = 1; j <= 3 && i + j < lines.length; j++) {
          const nextLine = lines[i + j]!;
          const fromMatch = nextLine.match(/\.from\(schema\.(\w+)\)/);
          if (fromMatch) {
            const table = 'schema.' + fromMatch[1]!;
            hits.push({ file: filePath, line: i + j + 1, rawLine: nextLine, table, kind: 'select' });
            break;
          }
        }
      }
    }
  }

  return hits;
}

// ---- Main -------------------------------------------------------------------

function main(): number {
  const allFiles: string[] = [];
  for (const dir of SCAN_DIRS) {
    allFiles.push(...walkTsFiles(resolve(REPO_ROOT, dir)));
  }

  // Filter out excluded files (compare relative paths from REPO_ROOT)
  const filesToScan = allFiles.filter((f) => {
    const rel = relative(REPO_ROOT, f);
    return !EXCLUDED_FILES.has(rel);
  });

  console.log(`Scanning ${filesToScan.length} .ts files in ${SCAN_DIRS.join(' + ')}...\n`);

  // Track per-file + per-table counts
  const allHits: RawQueryHit[] = [];
  const filesWithRawQueries = new Set<string>();

  for (const f of filesToScan) {
    const hits = scanFile(f);
    if (hits.length > 0) {
      filesWithRawQueries.add(f);
      allHits.push(...hits);
    }
  }

  // Bucket by allowed vs offender
  const allowed = allHits.filter((h) => ALLOWED_RAW_TABLES.has(h.table));
  const offenders = allHits.filter((h) => !ALLOWED_RAW_TABLES.has(h.table));

  // Print summary
  console.log('--- Raw query scan summary ---');
  console.log(`  Files scanned:    ${filesToScan.length}`);
  console.log(`  Files w/ raw:     ${filesWithRawQueries.size}`);
  console.log(`  Total raw hits:   ${allHits.length}`);
  console.log(`  Allowed (in allowlist): ${allowed.length}`);
  console.log(`  Offenders:        ${offenders.length}`);
  console.log('');

  // Print allowed (informational)
  if (allowed.length > 0) {
    console.log('--- Allowed raw queries (in ALLOWED_RAW_TABLES) ---');
    const byTable: Record<string, RawQueryHit[]> = {};
    for (const h of allowed) {
      (byTable[h.table] ??= []).push(h);
    }
    for (const [table, hits] of Object.entries(byTable)) {
      console.log(`  ${table}: ${hits.length} hit(s)`);
      for (const h of hits) {
        const rel = relative(REPO_ROOT, h.file);
        console.log(`    ${rel}:${h.line}`);
      }
    }
    console.log('');
  }

  // Print offenders (FAILures)
  if (offenders.length > 0) {
    console.log('--- ❌ OFFENDERS — raw queries on org-scoped tables ---');
    console.log('  These tables have an `orgId` column. The call MUST use the');
    console.log('  queryByOrg/updateByOrg/deleteByOrg helper. See src/lib/db-safety.ts.');
    console.log('');
    const byTable: Record<string, RawQueryHit[]> = {};
    for (const h of offenders) {
      (byTable[h.table] ??= []).push(h);
    }
    for (const [table, hits] of Object.entries(byTable)) {
      console.log(`  ${table} (${hits.length} hit${hits.length === 1 ? '' : 's'}):`);
      for (const h of hits) {
        const rel = relative(REPO_ROOT, h.file);
        console.log(`    ${rel}:${h.line}`);
        console.log(`      ${h.rawLine.trim()}`);
      }
    }
    console.log('');
    console.log('Fix: replace the raw query with the helper. Examples:');
    console.log('  Before:  await db.select().from(schema.bids).where(eq(schema.bids.id, id));');
    console.log('  After:   await queryByOrg(db, schema.bids, org.id).where(eq(schema.bids.id, id));');
    console.log('');
    console.log('  Before:  await db.update(schema.bids).set(updates).where(eq(schema.bids.id, id));');
    console.log('  After:   await updateByOrg(db, schema.bids, org.id).set(updates).where(eq(schema.bids.id, id));');
    console.log('');
    console.log('  Before:  await db.delete(schema.bids).where(eq(schema.bids.id, id));');
    console.log('  After:   await deleteByOrg(db, schema.bids, org.id).where(eq(schema.bids.id, id));');
    console.log('');
    return 1;
  }

  console.log('--- ✅ PASS — no raw queries on org-scoped tables ---');
  console.log('');
  console.log('All raw queries in src/routes/ + src/lib/ target tables in');
  console.log('ALLOWED_RAW_TABLES (indirectly-scoped or non-scoped).');
  return 0;
}

process.exit(main());
